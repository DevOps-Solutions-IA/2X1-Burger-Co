import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { WhatsappPaidSaleNotifications } from '../whatsapp-channel/transactional-documents/whatsapp-paid-sale-notifications';
import { resolveTransactionalRecipient } from '../whatsapp-channel/transactional-documents/transactional-recipient';
import {
  CashMovementType,
  CashSessionStatus,
  CustomerConsentChannel,
  CustomerConsentPurpose,
  DeliveryIssueStatus,
  DeliveryIssueType,
  DeliveryLocationInboxStatus,
  DiningTableStatus,
  DeliveryWorkflowStatus,
  OperationalAlertSeverity,
  OperationalAlertStatus,
  OrderTicketStatus,
  OrderTicketType,
  PaymentIntentStatus,
  Prisma,
  ProductKind,
  SaleChannel,
  SaleStatus,
} from '@prisma/client';
import QRCode from 'qrcode';
import { assertExpectedDeliveryFee } from '../../delivery/delivery-pricing/delivery-quote-fence';
import { createHash } from 'node:crypto';
import { renderDeliveryReceiptPdf } from './delivery-receipt.renderer';
import { resolveReceiptOperator } from './receipt-operator';
import { resolveReceiptBusinessProfile } from './receipt-business-profile';
import { assertRecoveryFinancialEvidence, assertRecoverySaleCycle, recoveryFinancialEvidenceSelect, requireRecoveryReason } from './order-recovery.policy';
import { resolveThermalPrinterSettings } from '../settings/thermal-printer-settings';
import { publicKitchenOrder, type KitchenPublicId } from './kitchen-public-projection';
import { kitchenTvModifiers, kitchenTvNote } from './kitchen-tv-privacy';
import { kitchenTvPaidScope } from './kitchen-tv-scope';
import { captureKitchenServedSnapshot, extendKitchenServedSnapshot, kitchenPreparationKey, pendingKitchenPreparation, type KitchenServedSnapshot } from './kitchen-preparation-progress';
import { resolveKitchenPreparationProducts } from './kitchen-preparation-products';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toDecimal, toNumber } from '../../common/utils/decimal.util';
import { requireOpenCashSession } from '../../common/utils/cash-session-lock.util';
import type { AuthUser } from '../../common/types/auth-user.type';
import { CreateSaleDto } from '../sales/dto/create-sale.dto';
import { SalesService } from '../sales/sales.service';
import { restoreSaleStockFromEvidence } from '../sales/sale-stock-evidence';
import { RealtimeService } from '../realtime/realtime.service';
import { TablesService } from '../tables/tables.service';
import { DeliveryPricingService } from '../../delivery/delivery-pricing/delivery-pricing.service';
import { CheckoutOrderTicketDto } from './dto/checkout-order-ticket.dto';
import { AssignDeliveryRiderDto } from './dto/assign-delivery-rider.dto';
import { ClaimOrderTicketDto } from './dto/claim-order-ticket.dto';
import { CreateOrderTicketDto } from './dto/create-order-ticket.dto';
import { ReplaceOrderTicketItemsDto } from './dto/replace-order-ticket-items.dto';
import { ReopenOrderTicketDto } from './dto/reopen-order-ticket.dto';
import { SyncWaiterOrderDto } from './dto/sync-waiter-order.dto';
import { UpdateDeliveryWorkflowDto } from './dto/update-delivery-workflow.dto';
import { UpdateOrderTicketDto } from './dto/update-order-ticket.dto';
import type { KitchenTransitionDto } from './dto/kitchen-transition.dto';
import type { ListOperationalOrdersDto } from './dto/list-operational-orders.dto';
import { normalizeSearchText, normalizePhone, normalizeAddressText as normalizeAddrForCustomer } from '../../common/normalization/customer-normalization';
import { classifyReferenceTextChange } from '../../delivery/destination-state/spatial-change-classifier';
import { resolveAtomicCoordinatePair } from '../../delivery/destination-state/destination-coordinate-pair';
import { DeliveryWorkflowService, type TransitionDeliveryWorkflowCommand } from '../delivery-operations/delivery-workflow.service';
import { DeliveryWorkflowError } from '../delivery-operations/persistence/delivery-workflow.repository';
import { DeliveryLocationPolicy } from '../delivery-operations/delivery-location.policy';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { CustomerNotificationService } from './customer-notifications/customer-notification.service';
import { deliveryOnTheWayMessage } from './customer-notifications/customer-notification.copy';
import { orderCreatedWithinNoticeRollout, orderNoticeRolloutAllows } from './customer-notifications/customer-notification.rollout';
import { commercialOrderNoticeMode, isOperationalOrderNoticeRecipient } from './customer-notifications/customer-notification.pilot-guard';
import { assertMoney, calculateOrderTotal, resolveDesiredOrderTotal } from './order-total-adjustment';

const SPATIAL_DESTINATION_PROVENANCE = ['CHECKOUT_COORDINATES', 'SERVER_GEOCODING', 'GOOGLE_PLACE', 'ORS_PLACE'];
const DELIVERY_OBSERVATION_TOLERANCE_METERS = 150;

const ACTIVE_ORDER_STATUSES: OrderTicketStatus[] = [
  OrderTicketStatus.OPEN,
  OrderTicketStatus.IN_PREPARATION,
  OrderTicketStatus.SERVED,
  OrderTicketStatus.PAYMENT_PENDING,
];

function isValidDeliveryPoint(latitude: number, longitude: number) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

const KITCHEN_MANAGED_STATUSES = new Set<OrderTicketStatus>([
  OrderTicketStatus.OPEN,
  OrderTicketStatus.IN_PREPARATION,
  OrderTicketStatus.SERVED,
]);

const orderInclude = {
  table: true,
  sale: {
    include: {
      payments: {
        include: {
          paymentMethod: true,
        },
      },
    },
  },
  // A69/A70 (CRITICAL, blind red-team finding): `createdBy: true` used to fetch and serialize the
  // FULL `User` row — including `passwordHash`/`accessCodeHash`/`sessionVersion` — into the JSON
  // response of every route sharing this single `orderInclude` object (~30 call sites across this
  // file: findAll()/findOne()/create()/checkout()/kitchen transitions/delivery assignment/etc),
  // reachable by any `cashier`. Shaped to the SAME `{ id, fullName, accessName }` tier already
  // used two lines below for `assignedWaiter` — an order's creator can be a waiter (PIN/accessName
  // login) just as easily as a cashier/admin (email/password login), so `accessName` stays
  // relevant here unlike the email/password-only modules (sales/purchases/cash-register/expenses).
  createdBy: {
    select: {
      id: true,
      fullName: true,
      accessName: true,
    },
  },
  assignedWaiter: {
    select: {
      id: true,
      fullName: true,
      accessName: true,
    },
  },
  assignedRider: {
    select: {
      id: true,
      fullName: true,
    },
  },
  whatsappDeliveryOrder: {
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      publicPaymentTokenExpiresAt: true,
      paymentLinkCreatedAt: true,
      paymentLinkLastOpenedAt: true,
      paymentLinkOpenCount: true,
      paymentMethodSelectedAt: true,
      manuallyVerifiedAt: true,
      manuallyVerifiedById: true,
      orderReference: true,
      onlinePaymentProvider: true,
      providerPaymentId: true,
      providerReference: true,
      providerCheckoutUrl: true,
      providerStatus: true,
      onlinePaymentCreatedAt: true,
      onlinePaymentExpiresAt: true,
      onlinePaymentPaidAt: true,
      webhookLastEventAt: true,
      webhookEventCount: true,
      paymentFailureReason: true,
      paymentReviewReason: true,
      source: true,
      createdByAgentNameSnapshot: true,
      customerNameSnapshot: true,
      customerPhoneSnapshot: true,
      manuallyVerifiedBy: {
        select: {
          id: true,
          fullName: true,
          accessName: true,
        },
      },
      paymentEvents: {
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: {
          actor: {
            select: {
              id: true,
              fullName: true,
              accessName: true,
            },
          },
        },
      },
    },
  },
  orderCheckout: {
    select: {
      id: true,
      status: true,
      paymentPreference: true,
      total: true,
      currency: true,
      paymentIntents: {
        select: {
          id: true,
          attemptNumber: true,
          provider: true,
          amount: true,
          currency: true,
          status: true,
          failureCode: true,
          completedAt: true,
          updatedAt: true,
        },
        orderBy: { attemptNumber: 'desc' },
        take: 10,
      },
    },
  },
  items: {
    include: {
      product: {
        include: {
          category: true,
        },
      },
    },
    orderBy: {
      createdAt: 'asc',
    },
  },
} satisfies Prisma.OrderTicketInclude;

const waiterOrderSelect = {
  id: true,
  number: true,
  revision: true,
  status: true,
  servedAt: true,
  type: true,
  tableId: true,
  assignedWaiterId: true,
  waiterNameSnapshot: true,
  waiterAccessNameSnapshot: true,
  assignedAt: true,
  customerName: true,
  customerPhone: true,
  notes: true,
  subtotal: true,
  deliveryFee: true,
  deliveryFeeSuggested: true,
  deliveryFeeEdited: true,
  deliveryFeeEditReason: true,
  deliveryPricingStatus: true,
  deliveryPricingConfidence: true,
  deliveryPricingBreakdown: true,
  deliveryCalculationVersion: true,
  deliveryRequiresManualQuote: true,
  deliveryRouteProvider: true,
  deliveryWeatherProvider: true,
  deliveryGeocodingProvider: true,
  deliveryEstimatedMinutes: true,
  deliveryDistanceKm: true,
  deliveryZoneLabel: true,
  deliveryReference: true,
  deliveryLatitude: true,
  deliveryLongitude: true,
  deliveryLocationSource: true,
  deliveryLocationReceivedAt: true,
  updatedAt: true,
  createdById: true,
  createdBy: {
    select: {
      id: true,
      fullName: true,
    },
  },
  assignedWaiter: {
    select: {
      id: true,
      fullName: true,
      accessName: true,
    },
  },
  assignedRider: {
    select: {
      id: true,
      fullName: true,
    },
  },
  deliveryWorkflowStatus: true,
  assignedRiderId: true,
  assignedRiderAt: true,
  deliveryDispatchedAt: true,
  deliveryDeliveredAt: true,
  deliveryIssueAt: true,
  table: {
    select: {
      id: true,
      label: true,
      area: true,
      capacity: true,
    },
  },
  items: {
    select: {
      productId: true,
      quantity: true,
      unitPrice: true,
      notes: true,
      product: {
        select: {
          name: true,
          code: true,
          kind: true,
          currentStock: true,
          category: {
            select: {
              name: true,
            },
          },
        },
      },
    },
    orderBy: {
      createdAt: 'asc',
    },
  },
} as const;

const deliveryOrderSelect = {
  id: true,
  number: true,
  status: true,
  type: true,
  tableId: true,
  assignedRiderId: true,
  assignedRiderAt: true,
  deliveryWorkflowStatus: true,
  deliveryStatusUpdatedAt: true,
  deliveryDispatchedAt: true,
  deliveryDeliveredAt: true,
  deliveryIssueAt: true,
  servedAt: true,
  openedAt: true,
  customerName: true,
  customerPhone: true,
  deliveryReference: true,
  deliveryAddressNormalized: true,
  deliveryLatitude: true,
  deliveryLongitude: true,
  deliveryLogisticsLatitude: true,
  deliveryLogisticsLongitude: true,
  deliveryLogisticsReceivedAt: true,
  deliveryDestinationProvenance: true,
  deliveryDistanceKm: true,
  deliveryZoneLabel: true,
  deliveryFee: true,
  deliveryLocationSource: true,
  deliveryLocationReceivedAt: true,
  notes: true,
  subtotal: true,
  updatedAt: true,
  createdById: true,
  createdBy: {
    select: {
      id: true,
      fullName: true,
    },
  },
  assignedRider: {
    select: {
      id: true,
      fullName: true,
    },
  },
  whatsappDeliveryOrder: {
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      publicPaymentTokenExpiresAt: true,
      paymentLinkCreatedAt: true,
      paymentLinkLastOpenedAt: true,
      paymentLinkOpenCount: true,
      paymentMethodSelectedAt: true,
      manuallyVerifiedAt: true,
      manuallyVerifiedById: true,
      orderReference: true,
      onlinePaymentProvider: true,
      providerPaymentId: true,
      providerReference: true,
      providerCheckoutUrl: true,
      providerStatus: true,
      onlinePaymentCreatedAt: true,
      onlinePaymentExpiresAt: true,
      onlinePaymentPaidAt: true,
      webhookLastEventAt: true,
      webhookEventCount: true,
      paymentFailureReason: true,
      paymentReviewReason: true,
      source: true,
      createdByAgentNameSnapshot: true,
      customerNameSnapshot: true,
      customerPhoneSnapshot: true,
      manuallyVerifiedBy: {
        select: {
          id: true,
          fullName: true,
          accessName: true,
        },
      },
      paymentEvents: {
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: {
          actor: {
            select: {
              id: true,
              fullName: true,
              accessName: true,
            },
          },
        },
      },
    },
  },
  deliveryIssues: {
    where: {
      status: DeliveryIssueStatus.OPEN,
    },
    select: {
      id: true,
      issueType: true,
      summary: true,
      details: true,
      createdAt: true,
    },
    orderBy: {
      createdAt: 'desc',
    },
    take: 1,
  },
  table: {
    select: {
      id: true,
      label: true,
      area: true,
      capacity: true,
    },
  },
  items: {
    select: {
      productId: true,
      quantity: true,
      unitPrice: true,
      notes: true,
      product: {
        select: {
          name: true,
          code: true,
          kind: true,
          currentStock: true,
          category: {
            select: {
              name: true,
            },
          },
        },
      },
    },
    orderBy: {
      createdAt: 'asc',
    },
  },
} as const;

const ACTIVE_DELIVERY_WORKFLOW_STATUSES: DeliveryWorkflowStatus[] = [
  DeliveryWorkflowStatus.PENDING_ASSIGNMENT,
  DeliveryWorkflowStatus.ASSIGNED,
  DeliveryWorkflowStatus.IN_TRANSIT,
  DeliveryWorkflowStatus.ISSUE,
];

const DELIVERY_PAYMENT_TARGET = '3160527403';

// A69/A70/A73/A74: same COST_VISIBILITY_PERMISSION gate as products.service.ts (A65)/
// reports.service.ts (A67)/sales.service.ts (A69) — `orders.read`/`orders.create`/`orders.update`/
// `orders.checkout`/`delivery.*` (held by cashier/supervisor/waiter/delivery) stay reachable, but
// `items[].product.costPrice` is stripped from every HTTP response unless the caller also holds
// `products.update` (admin/inventory).
//
// A73 (CRITICAL, blind red-team finding, live PoC-confirmed): A69/A70 only applied this gate to
// findAll()/findOne(). Every OTHER call site below that reads `orderInclude`/`orderInclude`-shaped
// data and returns it straight to an HTTP response reachable by a non-cost-visible role
// (waiter/cashier/supervisor/delivery — only admin/inventory hold `products.update` per
// prisma/seed.ts) leaked the exact same `costPrice` scalar right back out through create()/
// update()/replaceItems()/syncWaiterOrder()/claim()/claimDelivery()/assignDeliveryRider()/
// updateDeliveryWorkflow()/checkout()/reopen()/transitionKitchen()/resolveDeliveryLocationInbox().
// All of those now strip via canViewOrderCost()/stripOrderItemsCost() too, exactly like
// findAll()/findOne() already did.
//
// Left UNCHANGED (verified not reachable with raw cost by any HTTP caller, see A73/A74 fix
// commit message for the full sweep table): createFromCanonicalCheckout() (only consumer is
// SofiaCreateOrderCommandHandler, which discards the result down to {id, number, replayed}
// scalars before it ever reaches a SecureCommand HTTP response — never serializes the order
// itself); generateCurrentDeliveryReceiptPdf()/generateDeliveryReceiptPdf() (renders a PDF from an
// explicit field allowlist — name/quantity/unitPrice/totalPrice — costPrice is never read into the
// render payload); captureDeliveryLocationFromWhatsapp()/applyDeliveryLocationFromWhatsapp() (no
// production caller anywhere in the codebase — only exercised by tests, not wired to any
// controller/webhook today); reconcileDeliveryWorkflowConsequences()/
// reconcilePendingDeliveryWorkflowConsequences() (private/worker-only — the HTTP-facing callers
// that consume their result — assignDeliveryRider()/claimDelivery()/updateDeliveryWorkflow() — are
// where the strip is applied instead); findWaiterActive()/findDeliveryActive()/listOperational()/
// listKitchenQueue()/findDeliveryLocationInbox() (all `select`-shaped with an explicit field
// allowlist that never includes `costPrice`).
const ORDER_COST_VISIBILITY_PERMISSION = 'products.update';

function canViewOrderCost(viewerPermissions: string[] | undefined) {
  return (viewerPermissions ?? []).includes(ORDER_COST_VISIBILITY_PERMISSION);
}

export function resolveDeliveryReceiptPayment(paymentMethod?: string | null) {
  if (paymentMethod === 'NEQUI_MANUAL') {
    return { label: 'Nequi', target: DELIVERY_PAYMENT_TARGET };
  }
  if (paymentMethod === 'CASH') {
    return { label: 'Efectivo contra entrega', target: null };
  }
  if (paymentMethod === 'ONLINE') {
    return { label: 'Pago en línea', target: null };
  }
  return { label: null, target: null };
}

@Injectable()
export class OrdersService {
  /**
   * A56/A57 (round 5) — module-scope allowlist for the `OrdersController`-exposed
   * `/orders/operational-alerts*` routes.
   *
   * `OperationalAlert` is a SHARED table: this service only ever creates rows with
   * `module: 'orders'` / `'deliveries'` / `'waiters'` (POS/kitchen/delivery/waiter-operational
   * signals meant for cashier/supervisor/waiter/delivery staff — e.g. "comanda lista para
   * cobro"), while SOFIA governance/production-safety alerts (`module: 'sofia'`, e.g.
   * `SOFIA_REAL_SEND_ATTEMPT_BLOCKED`, `SOFIA_NO_ACTIVE_PROMPT`) are created and owned by
   * `SofiaAlertsService` and are intentionally restricted to `@Roles('admin','supervisor')` +
   * `settings.read`/`settings.update` on their own dedicated route (`GET/POST
   * /admin/sofia/alerts*`, see `sofia.controller.ts`).
   *
   * Because both routes read/write the same table, this allowlist is the single source of
   * truth that keeps the two authorization surfaces from silently drifting apart again: any
   * module NOT in this list (most importantly `'sofia'`) must never be readable or mutable
   * through this less-privileged, POS-facing route, regardless of role or permission grants
   * on `OrdersController`. If a new operational-alert-producing module is added to this
   * service, add it here explicitly — do not widen this to "everything except sofia".
   */
  private static readonly ORDERS_OPERATIONAL_ALERT_MODULES: readonly string[] = [
    'orders',
    'deliveries',
    'waiters',
  ];

  private readonly deliveryLocationPolicy = new DeliveryLocationPolicy();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly salesService: SalesService,
    private readonly realtimeService: RealtimeService,
    private readonly deliveryPricingService: DeliveryPricingService,
    private readonly tablesService: TablesService,
    private readonly deliveryWorkflow: DeliveryWorkflowService,
    private readonly notificationOutbox: NotificationOutboxService,
    @Optional() private readonly modules?: ModuleRef,
  ) {}

  private isPrivilegedOrderOperator(actor: AuthUser) {
    return actor.roles.some((role) => ['admin', 'cashier', 'supervisor'].includes(role));
  }

  private getEffectiveOrderOwnerId(order: {
    assignedWaiterId?: string | null;
    createdById: string;
  }) {
    return order.assignedWaiterId ?? order.createdById;
  }

  private getEffectiveOrderOwnerName(order: {
    assignedWaiterId?: string | null;
    waiterNameSnapshot?: string | null;
    assignedWaiter?: { fullName: string } | null;
    createdBy?: { fullName: string } | null;
  }) {
    return order.waiterNameSnapshot ?? order.assignedWaiter?.fullName ?? order.createdBy?.fullName ?? 'otro mesero';
  }

  private maskPhoneForAudit(phone?: string | null) {
    const normalized = this.normalizeDeliveryPhone(phone);
    if (!normalized) {
      return null;
    }
    return `${'*'.repeat(Math.max(normalized.length - 4, 0))}${normalized.slice(-4)}`;
  }

  private normalizeItemSnapshotForComparison(
    items: Array<{
      productId: string;
      quantity: Prisma.Decimal | number;
      unitPrice: Prisma.Decimal | number;
      totalPrice: Prisma.Decimal | number;
      notes?: string | null;
    }>,
  ) {
    return items
      .map((item) => ({
        productId: item.productId,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        totalPrice: Number(item.totalPrice),
        notes: item.notes?.trim() ?? '',
      }))
      .sort((left, right) => {
        const byProduct = left.productId.localeCompare(right.productId);
        if (byProduct !== 0) return byProduct;
        const byNotes = left.notes.localeCompare(right.notes);
        if (byNotes !== 0) return byNotes;
        return left.quantity - right.quantity || left.unitPrice - right.unitPrice || left.totalPrice - right.totalPrice;
      });
  }

  private areCommercialItemsEqual(
    currentItems: Array<{
      productId: string;
      quantity: Prisma.Decimal | number;
      unitPrice: Prisma.Decimal | number;
      totalPrice: Prisma.Decimal | number;
      notes?: string | null;
    }>,
    nextItems: Array<{
      productId: string;
      quantity: Prisma.Decimal | number;
      unitPrice: Prisma.Decimal | number;
      totalPrice: Prisma.Decimal | number;
      notes?: string | null;
    }>,
  ) {
    return (
      JSON.stringify(this.normalizeItemSnapshotForComparison(currentItems)) ===
      JSON.stringify(this.normalizeItemSnapshotForComparison(nextItems))
    );
  }

  private readAuditJsonObject(value: Prisma.JsonValue | null | undefined) {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private async sendUpdatedDeliveryReceiptAfterCommercialChange(input: {
    order: {
      id: string;
      number: string;
      revision: number;
      customerPhone: string | null;
      subtotal: Prisma.Decimal | number;
    };
    actorId: string;
    previousTotal: Prisma.Decimal | number;
  }) {
    const idempotencyKey = `DELIVERY_RECEIPT_UPDATED_SENT:${input.order.id}:${input.order.revision}`;
    const phoneMasked = this.maskPhoneForAudit(input.order.customerPhone);

    await this.auditService.log({
      userId: input.actorId,
      action: 'DELIVERY_UPDATED_RECEIPT_SEND_REQUESTED',
      module: 'orders',
      entity: 'order_ticket',
      entityId: input.order.id,
      newValues: {
        revision: input.order.revision,
        previousTotal: input.previousTotal,
        newTotal: input.order.subtotal,
        receiptUpdated: true,
        sendAttempted: Boolean(phoneMasked),
        phoneMasked,
        idempotencyKey,
      },
    });

    if (!phoneMasked) {
      await this.auditService.log({
        userId: input.actorId,
        action: 'DELIVERY_UPDATED_RECEIPT_SEND_FAILED',
        module: 'orders',
        entity: 'order_ticket',
        entityId: input.order.id,
        newValues: {
          revision: input.order.revision,
          previousTotal: input.previousTotal,
          newTotal: input.order.subtotal,
          receiptUpdated: true,
          sendAttempted: false,
          sendSucceeded: false,
          failureReason: 'CUSTOMER_PHONE_MISSING',
          phoneMasked: null,
          idempotencyKey,
        },
      });
      return;
    }

    await this.notificationOutbox.enqueue({
      eventType: 'DELIVERY_RECEIPT_UPDATED',
      sourceEventId: idempotencyKey,
      aggregateType: 'ORDER_TICKET',
      aggregateId: input.order.id,
      aggregateVersion: input.order.revision,
      channel: CustomerConsentChannel.WHATSAPP,
      purpose: CustomerConsentPurpose.SERVICE,
      factEnvelope: {
        orderNumber: input.order.number,
        receiptUpdated: true,
        previousTotal: Number(input.previousTotal),
        total: Number(input.order.subtotal),
      },
      policyOutcome: 'SUPPRESSED',
      policyReason: 'AUTO_WHATSAPP_DISABLED',
    });
    await this.auditService.log({
      userId: input.actorId,
      action: 'DELIVERY_UPDATED_RECEIPT_SEND_SUPPRESSED',
      module: 'orders',
      entity: 'order_ticket',
      entityId: input.order.id,
      newValues: {
        revision: input.order.revision,
        receiptUpdated: true,
        sendAttempted: false,
        sendSucceeded: false,
        failureReason: 'AUTO_WHATSAPP_DISABLED',
        phoneMasked,
        idempotencyKey,
      },
    });
  }

  private getWaiterAssignmentSnapshot(actor: AuthUser) {
    return {
      assignedWaiterId: actor.sub,
      assignedAt: new Date(),
      waiterNameSnapshot: actor.fullName,
      waiterAccessNameSnapshot: actor.accessName ?? null,
    };
  }

  private assertWaiterOrderWriteAccess(
    order: {
      createdById: string;
      assignedWaiterId?: string | null;
      waiterNameSnapshot?: string | null;
      createdBy?: { fullName: string } | null;
      assignedWaiter?: { fullName: string } | null;
    },
    actor: AuthUser,
    options?: { allowClaim?: boolean },
  ) {
    if (this.isPrivilegedOrderOperator(actor) || !actor.roles.includes('waiter')) {
      return { shouldAssign: false };
    }

    const effectiveOwnerId = this.getEffectiveOrderOwnerId(order);
    if (effectiveOwnerId === actor.sub) {
      return { shouldAssign: !order.assignedWaiterId };
    }

    if (!order.assignedWaiterId && options?.allowClaim) {
      return { shouldAssign: true };
    }

    throw new ConflictException(
      !order.assignedWaiterId
        ? 'La comanda no está a tu cargo. Debes tomarla antes de guardar cambios.'
        : `La comanda la atiende ${this.getEffectiveOrderOwnerName(order)}.`,
    );
  }

  async findWaiterActive(actor: AuthUser) {
    const paidScope = await this.kitchenTvPaidScope();
    const where: Prisma.OrderTicketWhereInput = {
      OR: [
        { status: { in: ACTIVE_ORDER_STATUSES } },
        { status: OrderTicketStatus.PAID, servedAt: null, AND: [paidScope] },
      ],
    };

    if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
      where.type = OrderTicketType.DINE_IN;
      if (await this.tablesService.hasAnyActiveWaiterAssignments()) {
        const tableIds = await this.tablesService.findAssignedTableIdsForWaiter(actor.sub);
        if (!tableIds.size) {
          return [];
        }
        where.tableId = { in: [...tableIds] };
      }
    }

    return this.prisma.orderTicket.findMany({
      where,
      select: waiterOrderSelect,
      orderBy: { openedAt: 'desc' },
    });
  }

  findDeliveryActive(actor: AuthUser) {
    return this.prisma.orderTicket.findMany({
      where: {
        type: OrderTicketType.DELIVERY,
        status: {
          in: [...ACTIVE_ORDER_STATUSES, OrderTicketStatus.PAID],
        },
        deliveryWorkflowStatus: {
          in: ACTIVE_DELIVERY_WORKFLOW_STATUSES,
        },
        ...(actor.roles.includes('delivery')
          ? {
              OR: [{ assignedRiderId: actor.sub }, { assignedRiderId: null }],
            }
          : {}),
      },
      select: deliveryOrderSelect,
      orderBy: [
        { assignedRiderId: 'asc' },
        { deliveryWorkflowStatus: 'asc' },
        { deliveryStatusUpdatedAt: 'desc' },
        { updatedAt: 'desc' },
        { openedAt: 'desc' },
      ],
    });
  }

  findPosPendingService() {
    return this.prisma.orderTicket.findMany({
      where: { status: OrderTicketStatus.PAID, servedAt: null },
      select: {
        id: true, number: true, type: true, status: true, revision: true,
        servedAt: true, openedAt: true, updatedAt: true, customerName: true,
        waiterNameSnapshot: true,
        table: { select: { label: true } },
        createdBy: { select: { fullName: true } },
        assignedWaiter: { select: { fullName: true } },
        items: { select: { quantity: true, product: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
      },
      orderBy: [{ openedAt: 'desc' }, { id: 'asc' }],
    });
  }

  async findAll(status?: string, activeOnly = false, viewerPermissions?: string[]) {
    const filterStatuses = activeOnly
      ? ACTIVE_ORDER_STATUSES
      : status
        ? [status as OrderTicketStatus]
        : undefined;

    const orders = await this.prisma.orderTicket.findMany({
      where: {
        ...(filterStatuses
          ? {
              status: {
                in: filterStatuses,
              },
            }
          : {}),
      },
      include: orderInclude,
      orderBy: { openedAt: 'desc' },
    });

    if (canViewOrderCost(viewerPermissions)) {
      return orders;
    }

    return orders.map((order) => this.stripOrderItemsCost(order));
  }

  // A69: mirror products.service.ts's stripProductCost() / sales.service.ts's stripSaleCost() —
  // strip the raw `costPrice` scalar from every nested `items[].product` so a cashier viewing the
  // order list/detail cannot read supplier cost. Every real Prisma read through `orderInclude`
  // always includes `items`, but some pre-existing unit tests construct narrower mock payloads
  // (e.g. orders.phase8-operations.spec.ts's canonical-checkout-only fixture) that omit `items`
  // entirely — tolerate that shape rather than throwing, since there is nothing to strip.
  private stripOrderItemsCost<T extends { items?: Array<{ product: { costPrice: unknown } }> }>(order: T) {
    if (!order.items) {
      return order;
    }

    return {
      ...order,
      items: order.items.map((item) => {
        const { costPrice: _costPrice, ...productRest } = item.product;
        return { ...item, product: productRest };
      }),
    };
  }

  async listOperational(query: ListOperationalOrdersDto) {
    const where = this.operationalOrderWhere(query);
    const [total, items] = await this.prisma.$transaction([
      this.prisma.orderTicket.count({ where }),
      this.prisma.orderTicket.findMany({
        where,
        select: {
          id: true,
          number: true,
          revision: true,
          status: true,
          type: true,
          customerName: true,
          customerPhone: true,
          subtotal: true,
          deliveryFee: true,
          deliveryWorkflowStatus: true,
          deliveryStatusUpdatedAt: true,
          openedAt: true,
          updatedAt: true,
          assignedWaiter: { select: { id: true, fullName: true, accessName: true } },
          assignedRider: { select: { id: true, fullName: true } },
          orderCheckout: {
            select: {
              id: true,
              status: true,
              paymentPreference: true,
              paymentIntents: {
                select: { id: true, status: true, provider: true },
                orderBy: { attemptNumber: 'desc' },
                take: 1,
              },
            },
          },
          _count: { select: { items: true, customerServiceCases: true } },
        },
        orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
    return { items, page: query.page, limit: query.limit, total };
  }

  private async readKitchenTvQueue(query: ListOperationalOrdersDto, activeCashSessionId?: string, publicRead = false) {
    // Catalog burgers may be DIRECT_STOCK; kind alone would silently hide them.
    // Keep this opt-in: cashier/waiter serving panels still need the complete ticket.
    const preparationProducts: Prisma.ProductWhereInput | undefined = query.station === 'preparation'
      ? await resolveKitchenPreparationProducts(this.prisma)
      : undefined;
    const complete = query.snapshot === 'complete';
    if (preparationProducts && !complete) throw new BadRequestException({ code: 'KITCHEN_STATION_REQUIRES_COMPLETE_SNAPSHOT' });
    if (complete && query.page !== 1) throw new BadRequestException({ code: 'KITCHEN_SNAPSHOT_FIRST_PAGE_REQUIRED' });
    const where: Prisma.OrderTicketWhereInput = {
      ...await this.kitchenTvPendingWhere(),
      ...(activeCashSessionId ? { cashSessionId: activeCashSessionId, cashSession: { status: CashSessionStatus.OPEN } } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(preparationProducts ? { items: { some: { product: preparationProducts } } } : {}),
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.orderTicket.count({ where }),
      this.prisma.orderTicket.findMany({ where,
        select: { id: true, type: true, openedAt: true, notes: true,
          ...(!publicRead ? { number: true, revision: true, status: true, servedAt: true, updatedAt: true, customerName: true } : {}),
          ...(preparationProducts ? { kitchenServedSnapshot: true, kitchenPendingSince: true } : {}),
          table: { select: { label: true } },
          assignedWaiter: { select: { ...(!publicRead ? { fullName: true } : {}), ...(publicRead ? { id: true } : {}) } },
          items: { ...(preparationProducts ? { where: { product: preparationProducts } } : {}),
            select: { id: true, productId: true, quantity: true, notes: true,
            modifiersSnapshot: true, product: { select: {
              name: true, ...(!publicRead ? { code: true, category: { select: { slug: true } } } : {}),
            } } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
        orderBy: [{ openedAt: 'asc' }, { id: 'asc' }],
        skip: complete ? 0 : (query.page - 1) * query.limit, take: complete ? 10001 : query.limit,
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    if (complete && (total > 10000 || items.length !== total)) {
      throw new ConflictException({ code: 'KITCHEN_COMPLETE_SNAPSHOT_UNAVAILABLE' });
    }
    const pending = items.map(ticket => {
      let preparationBlocked: 'KITCHEN_BASELINE_INVALID' | 'KITCHEN_SERVED_QUANTITY_PROTECTED' | undefined;
      let preparationItems = ticket.items;
      if (preparationProducts) {
        try {
          preparationItems = pendingKitchenPreparation(ticket.items, ticket.kitchenServedSnapshot);
        } catch (error) {
          const response = error instanceof ConflictException ? error.getResponse() : null;
          if (!response || typeof response !== 'object' || !('code' in response) ||
              (response.code !== 'KITCHEN_BASELINE_INVALID' &&
               response.code !== 'KITCHEN_SERVED_QUANTITY_PROTECTED')) throw error;
          // Unverifiable evidence blocks this ticket without hiding it or relabeling the reason.
          preparationBlocked = response.code;
          preparationItems = [];
        }
      }
      return { ...ticket, items: preparationItems, preparationBlocked };
    }).filter(ticket => !preparationProducts || ticket.preparationBlocked || ticket.items.length > 0);
    if (preparationProducts) pending.sort((a, b) => {
      const time = (a.kitchenPendingSince ?? a.openedAt).getTime() - (b.kitchenPendingSince ?? b.openedAt).getTime();
      return time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    return { pending, complete, preparationProducts, total };
  }

  async listPublicKitchenQueue(activeCashSessionId: string, opaqueId: KitchenPublicId) {
    const { pending } = await this.readKitchenTvQueue(
      { view: 'tv', station: 'preparation', snapshot: 'complete', page: 1, limit: 100 },
      activeCashSessionId, true,
    );
    return pending.map(ticket => publicKitchenOrder(ticket, opaqueId));
  }

  async listKitchenQueue(query: ListOperationalOrdersDto, activeCashSessionId?: string) {
    if (query.station && query.view !== 'tv') {
      throw new BadRequestException({ code: 'KITCHEN_STATION_REQUIRES_TV_VIEW' });
    }
    if (query.view === 'tv') {
      const { pending, complete, preparationProducts, total } = await this.readKitchenTvQueue(query, activeCashSessionId);
      return { items: pending.map(ticket => {
        const customerName = ticket.type !== 'DINE_IN' ? kitchenTvNote(ticket.customerName) : null;
        return {
          id: ticket.id, number: ticket.number, revision: ticket.revision, status: ticket.status,
          type: ticket.type, servedAt: ticket.servedAt, openedAt: ticket.openedAt, updatedAt: ticket.updatedAt,
          ...(preparationProducts ? { kitchenPendingSince: ticket.kitchenPendingSince,
            kitchenRoundId: `${ticket.id}:${(ticket.kitchenPendingSince ?? ticket.openedAt).toISOString()}` } : {}),
          ...(ticket.preparationBlocked ? { preparationBlocked: ticket.preparationBlocked } : {}),
          table: ticket.table,
          ...(customerName ? { customerName: customerName.replace(/\s+/g, ' ').slice(0, 120) } : {}),
          assignedWaiter: ticket.assignedWaiter ? { fullName: kitchenTvNote(ticket.assignedWaiter.fullName) ?? 'Mesero' } : null,
          notes: kitchenTvNote(ticket.notes, ticket.customerName),
          items: ticket.items.map(item => ({ id: item.id, productId: item.productId,
            quantity: item.quantity, product: item.product, notes: kitchenTvNote(item.notes, ticket.customerName),
            modifiersSnapshot: kitchenTvModifiers(item.modifiersSnapshot, ticket.customerName) })),
        };
      }), page: query.page, limit: complete ? 10000 : query.limit, total: preparationProducts ? pending.length : total,
        ...(complete ? { snapshotComplete: true } : {}) };
    }
    const where: Prisma.OrderTicketWhereInput = {
      ...this.operationalOrderWhere(query),
      status: query.status ?? { in: [OrderTicketStatus.OPEN, OrderTicketStatus.IN_PREPARATION] },
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.orderTicket.count({ where }),
      this.prisma.orderTicket.findMany({
        where,
        select: {
          id: true,
          number: true,
          revision: true,
          status: true,
          type: true,
          customerName: true,
          notes: true,
          openedAt: true,
          updatedAt: true,
          items: {
            select: {
              id: true,
              productId: true,
              quantity: true,
              notes: true,
              modifiersSnapshot: true,
              product: { select: { name: true, code: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
          orderCheckout: {
            select: {
              id: true,
              status: true,
              paymentPreference: true,
              paymentIntents: {
                select: { id: true, status: true, provider: true },
                orderBy: { attemptNumber: 'desc' },
                take: 1,
              },
            },
          },
        },
        orderBy: [{ openedAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
    return { items, page: query.page, limit: query.limit, total };
  }

  async transitionKitchen(id: string, dto: KitchenTransitionDto, actor: AuthUser) {
    if (dto.action === 'MARK_SERVED') return this.markOrderServed(id, dto.expectedRevision, actor);
    if (!this.isPrivilegedOrderOperator(actor) || !actor.permissions.includes('orders.update')) {
      throw new ForbiddenException({ code: 'KITCHEN_TRANSITION_FORBIDDEN' });
    }

    const order = await this.prisma.orderTicket.findUnique({
      where: { id },
      select: { id: true, status: true, revision: true },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_TICKET_NOT_FOUND' });
    if (order.revision !== dto.expectedRevision) {
      throw new ConflictException({ code: 'STALE_ORDER_REVISION' });
    }
    const expectedStatus = dto.action === 'START_PREPARATION'
      ? OrderTicketStatus.OPEN
      : OrderTicketStatus.IN_PREPARATION;
    const nextStatus = dto.action === 'START_PREPARATION'
      ? OrderTicketStatus.IN_PREPARATION
      : OrderTicketStatus.SERVED;
    if (order.status !== expectedStatus) {
      throw new ConflictException({ code: 'KITCHEN_TRANSITION_BLOCKED' });
    }
    this.assertKitchenTransitionPolicy(order.status, nextStatus);

    const updated = await this.prisma.$transaction(async (tx) => {
      const preparationProducts = nextStatus === OrderTicketStatus.SERVED
        ? await resolveKitchenPreparationProducts(tx) : undefined;
      const servedSnapshot = nextStatus === OrderTicketStatus.SERVED
        ? captureKitchenServedSnapshot(await tx.orderTicketItem.findMany({ where: {
          orderTicketId: id, product: preparationProducts,
        } })) : undefined;
      const result = await tx.orderTicket.updateMany({
        where: {
          id,
          revision: dto.expectedRevision,
          status: expectedStatus,
        },
        data: {
          status: nextStatus,
          servedAt: nextStatus === OrderTicketStatus.SERVED ? new Date() : undefined,
          ...(servedSnapshot ? { kitchenServedSnapshot: servedSnapshot, kitchenPendingSince: null } : {}),
          revision: { increment: 1 },
        },
      });

      if (!result.count) {
        throw new ConflictException({ code: 'STALE_ORDER_REVISION' });
      }

      const transitioned = await tx.orderTicket.findUniqueOrThrow({
        where: { id },
        include: orderInclude,
      });

      await this.auditService.log({
        userId: actor.sub,
        action: 'KITCHEN_TRANSITION',
        module: 'orders',
        entity: 'order_ticket',
        entityId: id,
        oldValues: { status: order.status, revision: order.revision },
        newValues: {
          status: transitioned.status,
          revision: transitioned.revision,
          action: dto.action,
        },
      }, tx);

      return transitioned;
    });

    this.realtimeService.publishOrderUpdated({
      entityId: updated.id,
      orderType: updated.type,
      status: updated.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('orders');
    return canViewOrderCost(actor.permissions) ? updated : this.stripOrderItemsCost(updated);
  }

  private async kitchenTvPendingWhere(): Promise<Prisma.OrderTicketWhereInput> {
    return {
      AND: [await this.kitchenTvPaidScope()],
      servedAt: null,
      status: { in: [OrderTicketStatus.OPEN, OrderTicketStatus.IN_PREPARATION,
        OrderTicketStatus.PAYMENT_PENDING, OrderTicketStatus.PAID] },
    };
  }

  private async kitchenTvPaidScope() {
    const setting = await this.prisma.setting.findUnique({
      where: { key: 'operations.kitchen-tv-scope' }, select: { value: true },
    });
    return kitchenTvPaidScope(setting?.value);
  }

  private async kitchenProgressAfterEdit(
    tx: Prisma.TransactionClient,
    current: { id: string; status: OrderTicketStatus; servedAt: Date | null;
      openedAt: Date; kitchenServedSnapshot?: Prisma.JsonValue | null; kitchenPendingSince?: Date | null },
    items: Array<{ productId: string; quantity: Prisma.Decimal; notes?: string | null;
      modifiersSnapshot?: Prisma.InputJsonValue }>,
    expectedRevision?: number,
  ): Promise<{ kitchenPendingSince?: Date | null; servedAt?: null; status?: OrderTicketStatus;
    kitchenServedSnapshot?: KitchenServedSnapshot }> {
    if (expectedRevision === undefined) throw new ConflictException({ code: 'EXPECTED_ORDER_REVISION_REQUIRED' });
    // Unknown historical evidence is not a zero-served baseline.
    if (current.kitchenServedSnapshot == null) {
      throw new ConflictException({ code: 'KITCHEN_SERVED_BASELINE_REQUIRED',
        message: 'La comanda anterior no tiene registro verificable de preparacion servida. No se reenviara a cocina por inferencia.' });
    }
    const preparationProducts = await resolveKitchenPreparationProducts(tx);
    const products = await tx.product.findMany({ where: {
      AND: [preparationProducts, { id: { in: items.map(item => item.productId) } }],
    }, select: { id: true } });
    const ids = new Set(products.map(product => product.id));
    const previous = await tx.orderTicketItem.findMany({ where: {
      orderTicketId: current.id, product: preparationProducts,
    }, include: { product: { select: { kind: true, category: { select: { slug: true } } } } } });
    // A pre-fix SERVIDA ticket may omit adiciones fries from its recorded baseline.
    // Its servedAt plus no open round proves the persisted (not proposed) lines served.
    // Never rebuild legacy preparation keys or treat unknown/pending evidence as fully served.
    const newlyEligibleServed = current.servedAt && current.kitchenPendingSince == null
      ? previous.filter(item => item.product.kind !== ProductKind.PREPARED && item.product.category.slug !== 'hamburguesas')
      : [];
    const expandedBaseline = newlyEligibleServed.length
      ? extendKitchenServedSnapshot(current.kitchenServedSnapshot, newlyEligibleServed) : undefined;
    const baseline = expandedBaseline ?? current.kitchenServedSnapshot;
    const before = pendingKitchenPreparation(previous, baseline);
    const after = pendingKitchenPreparation(items.filter(item => ids.has(item.productId)), baseline);
    const hasPending = after.length > 0;
    return {
      ...(expandedBaseline ? { kitchenServedSnapshot: expandedBaseline } : {}),
      kitchenPendingSince: hasPending
        ? before.length > 0 ? current.kitchenPendingSince ?? current.openedAt
          : new Date(Math.max(Date.now(), (current.servedAt?.getTime() ?? 0) + 1))
        : null,
      ...(hasPending && (current.servedAt || current.status === OrderTicketStatus.SERVED)
        ? { servedAt: null, status: current.status === OrderTicketStatus.SERVED ? OrderTicketStatus.OPEN : current.status }
        : {}),
    };
  }

  // Read-only outcome reconciliation. Never repeats a kitchen mutation or
  // notification, and exposes only the same operator's service authority.
  async getKitchenServiceOutcome(id: string, actor: AuthUser) {
    const privileged = this.isPrivilegedOrderOperator(actor);
    if ((!privileged && !actor.roles.includes('waiter')) || !actor.permissions.includes('orders.update')) {
      throw new ForbiddenException({ code: 'KITCHEN_TRANSITION_FORBIDDEN' });
    }
    const current = await this.prisma.orderTicket.findUnique({ where: { id }, select: {
      id: true, revision: true, status: true, servedAt: true, kitchenPendingSince: true,
      type: true, tableId: true, createdById: true, assignedWaiterId: true,
    } });
    if (!current) throw new NotFoundException({ code: 'ORDER_TICKET_NOT_FOUND' });
    if (!privileged) {
      if (current.type !== OrderTicketType.DINE_IN) throw new ForbiddenException({ code: 'WAITER_TABLE_ONLY' });
      this.assertWaiterOrderWriteAccess(current, actor);
      await this.tablesService.assertWaiterCanOperateTable(actor, current.tableId);
    }
    return { id: current.id, revision: current.revision, status: current.status,
      servedAt: current.servedAt, kitchenPendingSince: current.kitchenPendingSince };
  }

  private async markOrderServed(id: string, expectedRevision: number, actor: AuthUser) {
    const privileged = this.isPrivilegedOrderOperator(actor);
    if ((!privileged && !actor.roles.includes('waiter')) || !actor.permissions.includes('orders.update')) {
      throw new ForbiddenException({ code: 'KITCHEN_TRANSITION_FORBIDDEN' });
    }
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
      throw new BadRequestException({ code: 'EXPECTED_ORDER_REVISION_REQUIRED' });
    }
    const result = await this.prisma.$transaction(async tx => {
      // Serialize with checkout/reopen/item updates; serving never rewrites their snapshots.
      await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${id} FOR UPDATE`;
      const preparationProducts = await resolveKitchenPreparationProducts(tx);
      const current = await tx.orderTicket.findUnique({ where: { id }, select: {
        id: true, status: true, revision: true, servedAt: true, type: true,
        kitchenPendingSince: true,
        items: { where: { product: preparationProducts }, select: {
          productId: true, quantity: true, notes: true, modifiersSnapshot: true,
        } },
        tableId: true, createdById: true, assignedWaiterId: true,
      } });
      if (!current) throw new NotFoundException({ code: 'ORDER_TICKET_NOT_FOUND' });
      if (!privileged) {
        if (current.type !== OrderTicketType.DINE_IN) throw new ForbiddenException({ code: 'WAITER_TABLE_ONLY' });
        this.assertWaiterOrderWriteAccess(current, actor);
        await this.tablesService.assertWaiterCanOperateTable(actor, current.tableId, tx);
      }
      if (current.status === OrderTicketStatus.CANCELLED) throw new ConflictException({ code: 'KITCHEN_TRANSITION_BLOCKED' });
      if (current.servedAt || current.status === OrderTicketStatus.SERVED) {
        if (expectedRevision !== current.revision && expectedRevision + 1 !== current.revision) {
          throw new ConflictException({ code: 'STALE_ORDER_REVISION' });
        }
        return { id: current.id, status: current.status, revision: current.revision,
          servedAt: current.servedAt, alreadyServed: true, type: current.type };
      }
      if (current.revision !== expectedRevision) throw new ConflictException({ code: 'STALE_ORDER_REVISION' });
      const status = current.status === OrderTicketStatus.PAID || current.status === OrderTicketStatus.PAYMENT_PENDING
        ? current.status : OrderTicketStatus.SERVED;
      const servedSnapshot = captureKitchenServedSnapshot(current.items ?? []);
      const updated = await tx.orderTicket.update({ where: { id }, data: {
        status, servedAt: new Date(Math.max(Date.now(), current.kitchenPendingSince?.getTime() ?? 0)),
        kitchenServedSnapshot: servedSnapshot,
        kitchenPendingSince: null, revision: { increment: 1 },
      }, select: { id: true, status: true, revision: true, servedAt: true, type: true } });
      await this.auditService.log({ userId: actor.sub, action: 'KITCHEN_TRANSITION', module: 'orders',
        entity: 'order_ticket', entityId: id,
        oldValues: { status: current.status, revision: current.revision, servedAt: null },
        newValues: { status: updated.status, revision: updated.revision,
          servedAt: updated.servedAt, kitchenServedSnapshot: servedSnapshot, action: 'MARK_SERVED' },
      }, tx);
      return { ...updated, alreadyServed: false };
    });
    if (!result.alreadyServed) {
      this.realtimeService.publishOrderUpdated({ entityId: result.id, status: result.status,
        orderType: result.type, actorId: actor.sub });
      this.realtimeService.publishOperationalRefresh('orders');
    }
    // A kitchen transition and an outbound message have different authorities.
    // SERVIDA is already committed: never let a disconnected WhatsApp account
    // undo kitchen progress or imply a message was sent.
    if (!result.alreadyServed && (result.type === OrderTicketType.TAKEAWAY || result.type === OrderTicketType.DELIVERY) && this.modules) {
      try {
        const notices = this.modules.get(CustomerNotificationService, { strict: false });
        const notification = result.type === OrderTicketType.TAKEAWAY
          ? await notices.onTakeawayServed(result.id, result.revision, actor, result.servedAt!)
          : await notices.onDeliveryServed(result.id, result.revision, actor, result.servedAt!);
        return { ...result, notification };
      } catch {
        return { ...result, notification: {
          status: 'NOT_REGISTERED' as const, sent: false as const,
          reasonCode: 'NOTIFICATION_REGISTRATION_UNCONFIRMED',
        } };
      }
    }
    return result;
  }

  private assertKitchenStatusIsNotChangedOutsideKitchenAuthority(
    currentStatus: OrderTicketStatus,
    requestedStatus: OrderTicketStatus | undefined,
  ) {
    if (
      requestedStatus === undefined ||
      requestedStatus === currentStatus ||
      !KITCHEN_MANAGED_STATUSES.has(requestedStatus)
    ) {
      return;
    }

    throw new ConflictException({
      code: 'KITCHEN_TRANSITION_REQUIRES_GOVERNED_ENDPOINT',
    });
  }

  private assertKitchenTransitionPolicy(
    currentStatus: OrderTicketStatus,
    requestedStatus: OrderTicketStatus,
  ) {
    if (currentStatus === requestedStatus) {
      return;
    }

    const allowed =
      (currentStatus === OrderTicketStatus.OPEN &&
        requestedStatus === OrderTicketStatus.IN_PREPARATION) ||
      (currentStatus === OrderTicketStatus.IN_PREPARATION &&
        requestedStatus === OrderTicketStatus.SERVED);
    if (!allowed) {
      throw new ConflictException({ code: 'KITCHEN_TRANSITION_BLOCKED' });
    }
  }

  private operationalOrderWhere(query: ListOperationalOrdersDto): Prisma.OrderTicketWhereInput {
    const activeStatuses = { in: ACTIVE_ORDER_STATUSES };
    const search = query.q?.trim();
    return {
      ...(query.status
        ? { status: query.status }
        : query.activeOnly === 'true'
          ? { status: activeStatuses }
          : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(query.deliveryWorkflowStatus ? { deliveryWorkflowStatus: query.deliveryWorkflowStatus } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' } },
              { customerName: { contains: search, mode: 'insensitive' } },
              { customerPhone: { contains: search } },
            ],
          }
        : {}),
    };
  }

  private assertDeliveryOrder(order: {
    type: OrderTicketType;
    status: OrderTicketStatus;
  }) {
    if (order.type !== OrderTicketType.DELIVERY) {
      throw new BadRequestException('Solo las comandas de domicilio usan este flujo.');
    }

    if (order.status === OrderTicketStatus.CANCELLED) {
      throw new BadRequestException('La comanda ya está cerrada.');
    }
  }

  private assertDeliveryWorkflowAccess(
    order: {
      assignedRiderId?: string | null;
      assignedRider?: { fullName: string } | null;
    },
    actor: AuthUser,
    options?: { allowClaim?: boolean },
  ) {
    if (this.isPrivilegedOrderOperator(actor) || !actor.roles.includes('delivery')) {
      return { shouldAssignToActor: false };
    }

    if (order.assignedRiderId === actor.sub) {
      return { shouldAssignToActor: false };
    }

    if (!order.assignedRiderId && options?.allowClaim) {
      return { shouldAssignToActor: true };
    }

    throw new ConflictException(
      order.assignedRider?.fullName
        ? `El domicilio ya está asignado a ${order.assignedRider.fullName}.`
        : 'El domicilio no está asignado a tu usuario.',
    );
  }

  private buildDeliveryIssueSummary(issueType: DeliveryIssueType, fallback?: string | null) {
    if (fallback?.trim()) {
      return fallback.trim();
    }

    switch (issueType) {
      case DeliveryIssueType.CUSTOMER_UNREACHABLE:
        return 'El cliente no respondió durante el intento de entrega.';
      case DeliveryIssueType.INCOMPLETE_ADDRESS:
        return 'La dirección compartida por el cliente no es suficiente para completar la entrega.';
      case DeliveryIssueType.LOCATION_MISMATCH:
        return 'La ubicación recibida no coincide con la dirección informada para el domicilio.';
      case DeliveryIssueType.PAYMENT_PENDING:
        return 'El domicilio quedó bloqueado por una validación pendiente del pago.';
      case DeliveryIssueType.DELIVERY_REJECTED:
        return 'El cliente rechazó la entrega al momento del intento.';
      case DeliveryIssueType.ROUTE_INCIDENT:
        return 'Se reportó una novedad de ruta durante el reparto.';
      default:
        return 'Se registró una novedad operativa en el domicilio.';
    }
  }

  private async createOperationalAlert(input: {
    type: string;
    module: string;
    severity: OperationalAlertSeverity;
    title: string;
    message: string;
    entityType?: string | null;
    entityId?: string | null;
    actorId?: string | null;
    deliveryLocationInboxId?: string | null;
    deliveryIssueId?: string | null;
    metadata?: Prisma.InputJsonValue | null;
  }) {
    const alert = await this.prisma.operationalAlert.create({
      data: {
        type: input.type,
        module: input.module,
        severity: input.severity,
        title: input.title,
        message: input.message,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        actorId: input.actorId ?? null,
        deliveryLocationInboxId: input.deliveryLocationInboxId ?? null,
        deliveryIssueId: input.deliveryIssueId ?? null,
        metadata: input.metadata ?? undefined,
      },
    });

    this.realtimeService.publishOperationalAlertUpdated({
      alertId: alert.id,
      module: alert.module,
      severity: alert.severity,
      status: alert.status,
      entityType: alert.entityType,
      entityId: alert.entityId,
    });

    return alert;
  }

  private async resolveOperationalAlerts(input: {
    module?: string;
    entityType?: string;
    entityId?: string;
    types?: string[];
    resolvedById?: string | null;
  }) {
    const alerts = await this.prisma.operationalAlert.findMany({
      where: {
        ...(input.module ? { module: input.module } : {}),
        ...(input.entityType ? { entityType: input.entityType } : {}),
        ...(input.entityId ? { entityId: input.entityId } : {}),
        ...(input.types?.length ? { type: { in: input.types } } : {}),
        status: {
          in: [OperationalAlertStatus.OPEN, OperationalAlertStatus.ACKNOWLEDGED],
        },
      },
    });

    if (!alerts.length) {
      return;
    }

    await this.prisma.operationalAlert.updateMany({
      where: {
        id: {
          in: alerts.map((alert) => alert.id),
        },
      },
      data: {
        status: OperationalAlertStatus.RESOLVED,
        resolvedById: input.resolvedById ?? null,
        resolvedAt: new Date(),
      },
    });

    for (const alert of alerts) {
      this.realtimeService.publishOperationalAlertUpdated({
        alertId: alert.id,
        module: alert.module,
        severity: alert.severity,
        status: OperationalAlertStatus.RESOLVED,
        entityType: alert.entityType,
        entityId: alert.entityId,
      });
    }
  }

  private async resolveOperationalAlertsInTransaction(
    tx: Prisma.TransactionClient,
    input: {
      module?: string;
      entityType?: string;
      entityId?: string;
      types?: string[];
      resolvedById?: string | null;
    },
  ) {
    const alerts = await tx.operationalAlert.findMany({
      where: {
        ...(input.module ? { module: input.module } : {}),
        ...(input.entityType ? { entityType: input.entityType } : {}),
        ...(input.entityId ? { entityId: input.entityId } : {}),
        ...(input.types?.length ? { type: { in: input.types } } : {}),
        status: { in: [OperationalAlertStatus.OPEN, OperationalAlertStatus.ACKNOWLEDGED] },
      },
    });
    if (!alerts.length) return [];

    await tx.operationalAlert.updateMany({
      where: { id: { in: alerts.map((alert) => alert.id) } },
      data: {
        status: OperationalAlertStatus.RESOLVED,
        resolvedById: input.resolvedById ?? null,
        resolvedAt: new Date(),
      },
    });
    return alerts;
  }

  private publishOperationalAlert(alert: {
    id: string;
    module: string;
    severity: OperationalAlertSeverity;
    status: OperationalAlertStatus;
    entityType: string | null;
    entityId: string | null;
  }) {
    this.realtimeService.publishOperationalAlertUpdated({
      alertId: alert.id,
      module: alert.module,
      severity: alert.severity,
      status: alert.status,
      entityType: alert.entityType,
      entityId: alert.entityId,
    });
  }

  private deliveryLocationReviewReason(
    order: { deliveryDestinationProvenance?: string | null;
      deliveryLatitude?: Prisma.Decimal | null; deliveryLongitude?: Prisma.Decimal | null },
    incomingLatitude: number,
    incomingLongitude: number,
  ) {
    if (!isValidDeliveryPoint(incomingLatitude, incomingLongitude)) return 'INVALID_OBSERVATION';
    const { deliveryDestinationProvenance, deliveryLatitude, deliveryLongitude } = order;
    if (!SPATIAL_DESTINATION_PROVENANCE.includes(deliveryDestinationProvenance ?? '') ||
        deliveryLatitude == null || deliveryLongitude == null) {
      return 'COMMERCIAL_DESTINATION_WITHOUT_ANCHOR';
    }
    const latitudeDeltaMeters = (Number(deliveryLatitude) - incomingLatitude) * 111_320;
    const longitudeDeltaMeters = (Number(deliveryLongitude) - incomingLongitude) *
      111_320 * Math.cos((incomingLatitude * Math.PI) / 180);
    return Math.hypot(latitudeDeltaMeters, longitudeDeltaMeters) > DELIVERY_OBSERVATION_TOLERANCE_METERS
      ? 'COMMERCIAL_COORDINATES_MISMATCH' : null;
  }

  private resolveDeliveryLocationMatch(
    activeDeliveryOrders: Array<{
      id: string;
      type: OrderTicketType;
      status: OrderTicketStatus;
      customerPhone: string | null;
      deliveryCustomerId: string | null;
      deliveryDestinationRevision: number;
    }>,
    senderPhoneCandidates: string[],
  ) {
    const decision = this.deliveryLocationPolicy.resolveMatch(
      senderPhoneCandidates,
      activeDeliveryOrders.map((order) => ({
        orderId: order.id,
        fulfillment: order.type,
        active: ACTIVE_ORDER_STATUSES.includes(order.status),
        customerPhone: order.customerPhone,
      })),
    );
    if (decision.status === 'REQUIRES_REVIEW') return decision;
    const order = activeDeliveryOrders.find((candidate) => candidate.id === decision.orderId);
    return order ? { ...decision, order } : { status: 'REQUIRES_REVIEW' as const, reason: 'NO_MATCH' as const };
  }

  async findOne(id: string, viewerPermissions?: string[]) {
    const order = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: orderInclude,
    });

    if (!order) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    return canViewOrderCost(viewerPermissions) ? order : this.stripOrderItemsCost(order);
  }

  /* Cuenta vigente para visualización: renderiza el estado actual de la orden
     con el tipo correcto (inicial o actualizada) sin generar auditoría nueva.
     `actor` se exige para reutilizar la misma verificación de propiedad que ya
     protege claimDelivery()/updateDeliveryWorkflow() sobre este mismo recurso:
     un domiciliario solo puede ver la cuenta de sus propios domicilios (o de
     domicilios aún sin asignar), nunca de un domicilio ajeno. */
  async generateCurrentDeliveryReceiptPdf(id: string, actor: AuthUser) {
    if (!actor || !this.isPrivilegedOrderOperator(actor) && !actor.roles.includes('delivery')) {
      throw new ForbiddenException('No tiene acceso a la cuenta de domicilio.');
    }
    const version = await this.getDeliveryCommercialVersion(id);
    // Authorization is checked against the exact row rendered, not a prior read
    // that could become stale when a courier is reassigned.
    return this.generateDeliveryReceiptPdf(id, { updated: version > 1, skipAudit: true, receiptViewer: actor });
  }

  // Internal-only rendering for the persisted transactional intent pipeline.
  // That pipeline verifies the canonical order binding before and after PDF
  // generation; no HTTP controller may call this internal rendering entry point.
  async renderCanonicalDeliveryReceiptForIntent(id: string) {
    const version = await this.getDeliveryCommercialVersion(id);
    return this.generateDeliveryReceiptPdf(id, { updated: version > 1, skipAudit: true });
  }

  async generateDeliveryReceiptPdf(
    id: string,
    options?: { updated?: boolean; actorId?: string; skipAudit?: boolean; receiptViewer?: AuthUser },
  ) {
    const order = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: orderInclude,
    });

    if (!order) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    if (order.type !== OrderTicketType.DELIVERY) {
      throw new BadRequestException('Solo las comandas de domicilio pueden generar una cuenta pendiente.');
    }

    if (options?.receiptViewer) {
      this.assertDeliveryWorkflowAccess(order, options.receiptViewer, { allowClaim: true });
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
    const receiptFooter =
      typeof posDefaults.receiptFooter === 'string' && posDefaults.receiptFooter.trim()
        ? posDefaults.receiptFooter.trim()
        : 'Gracias por tu pedido';
    const whatsappUrl = this.buildWhatsAppUrl(profile.phone);
    const qrBuffer = whatsappUrl
      ? await QRCode.toBuffer(whatsappUrl, {
          margin: 1,
          width: 180,
          color: {
            dark: '#000000',
            light: '#ffffff',
          },
        })
      : null;

    const version = await this.getDeliveryCommercialVersion(id);
    const itemsSubtotal = order.items.reduce((acc, item) => acc.add(item.totalPrice), new Prisma.Decimal(0)).toNumber();
    const payment = resolveDeliveryReceiptPayment(order.whatsappDeliveryOrder?.paymentMethod);

    const pdf = await renderDeliveryReceiptPdf({
      paperWidthMm: resolveThermalPrinterSettings(settingsMap.get('printing.thermal')).paperWidthMm,
      businessName: profile.name,
      businessAddress: profile.address,
      businessPhone: profile.phone,
      businessTaxId: profile.taxId,
      businessEmail: profile.email,
      receiptFooter,
      updated: Boolean(options?.updated),
      orderNumber: order.number,
      version,
      generatedAt: new Date(),
      operator: resolveReceiptOperator(order),
      customerName: order.customerName,
      deliveryReference: order.deliveryReference,
      notes: order.notes,
      paymentMethodLabel: payment.label,
      paymentTarget: payment.target,
      items: order.items.map((item) => ({
        name: item.product.name,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        totalPrice: Number(item.totalPrice),
        notes: item.notes,
      })),
      itemsSubtotal,
      deliveryFee: Number(order.deliveryFee),
      manualCharge: Number(order.manualCharge),
      discount: Number(order.discount),
      total: Number(order.subtotal),
      qrBuffer,
    });

    if (!options?.updated && !options?.skipAudit) {
      await this.auditService.log({
        userId: options?.actorId,
        action: 'DELIVERY_RECEIPT_INITIAL_GENERATED',
        module: 'orders',
        entity: 'order_ticket',
        entityId: order.id,
        newValues: {
          receiptVersion: version,
          receiptType: 'INITIAL',
          newTotal: order.subtotal,
          deliveryFee: order.deliveryFee,
          generatedAt: new Date().toISOString(),
        },
      });
    }

    return pdf;
  }

  /* Versión comercial de la cuenta: 1 (creación) + una por cada cambio comercial
     auditado. La columna `revision` NO sirve como versión: también se incrementa
     por eventos técnicos como la ubicación logistics-only. */
  async getDeliveryCommercialVersion(orderId: string): Promise<number> {
    const refreshed = await this.prisma.auditLog.count({
      where: {
        module: 'orders',
        entity: 'order_ticket',
        entityId: orderId,
        action: 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED',
      },
    });
    return refreshed + 1;
  }

  async getDeliveryReceiptStatus(orderId: string, actor: AuthUser) {
    if (!actor || !this.isPrivilegedOrderOperator(actor) && !actor.roles.includes('delivery')) {
      throw new ForbiddenException('No tiene acceso a la cuenta de domicilio.');
    }
    const order = await this.prisma.orderTicket.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        type: true,
        number: true,
        subtotal: true,
        deliveryFee: true,
        openedAt: true,
        assignedRiderId: true,
        assignedRider: { select: { fullName: true } },
      },
    });
    if (!order) throw new NotFoundException('No se encontró la comanda.');
    if (order.type !== OrderTicketType.DELIVERY) {
      throw new BadRequestException('Solo las comandas de domicilio tienen cuenta de domicilio.');
    }

    this.assertDeliveryWorkflowAccess(order, actor, { allowClaim: true });

    const version = await this.getDeliveryCommercialVersion(orderId);
    const sendEvents = await this.prisma.auditLog.findMany({
      where: {
        entityId: orderId,
        action: {
          in: [
            'DELIVERY_RECEIPT_INITIAL_SEND_REQUESTED',
            'DELIVERY_RECEIPT_INITIAL_SENT',
            'DELIVERY_RECEIPT_INITIAL_SEND_FAILED',
            'DELIVERY_UPDATED_RECEIPT_SEND_REQUESTED',
            'DELIVERY_UPDATED_RECEIPT_SENT',
            'DELIVERY_UPDATED_RECEIPT_SEND_FAILED',
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 6,
    });
    const lastRefresh = await this.prisma.auditLog.findFirst({
      where: { entityId: orderId, action: 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED' },
      orderBy: { createdAt: 'desc' },
    });
    /* Compatibilidad con envíos iniciales previos al estándar de eventos. */
    const legacyInitialSend = await this.prisma.auditLog.findFirst({
      where: { entityId: orderId, module: 'whatsapp', entity: 'delivery_order_summary', action: 'SEND' },
      orderBy: { createdAt: 'desc' },
    });

    const latest = sendEvents[0] ?? null;
    let sendStatus: string = 'NOT_REQUESTED';
    let sentAt: string | null = null;
    if (latest) {
      const values = this.readAuditJsonObject(latest.newValues);
      if (latest.action.endsWith('_SENT')) {
        sendStatus = 'SENT';
        sentAt = latest.createdAt.toISOString();
      } else if (latest.action.endsWith('_SEND_FAILED')) {
        sendStatus = values.failureReason === 'CUSTOMER_PHONE_MISSING' ? 'SKIPPED_NO_PHONE' : 'FAILED';
      } else {
        sendStatus = 'PENDING';
      }
    } else if (legacyInitialSend) {
      sendStatus = 'SENT';
      sentAt = legacyInitialSend.createdAt.toISOString();
    }

    return {
      orderId: order.id,
      orderNumber: order.number,
      version,
      status: 'ACTIVE',
      total: Number(order.subtotal),
      deliveryFee: Number(order.deliveryFee),
      lastGeneratedAt: (lastRefresh?.createdAt ?? order.openedAt).toISOString(),
      sendStatus,
      sentAt,
    };
  }

  async getDeliveryReceiptHistory(orderId: string, actor: AuthUser) {
    if (!actor || !this.isPrivilegedOrderOperator(actor) && !actor.roles.includes('delivery')) {
      throw new ForbiddenException('No tiene acceso a la cuenta de domicilio.');
    }
    const order = await this.prisma.orderTicket.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        type: true,
        number: true,
        subtotal: true,
        openedAt: true,
        assignedRiderId: true,
        assignedRider: { select: { fullName: true } },
      },
    });
    if (!order) throw new NotFoundException('No se encontró la comanda.');
    if (order.type !== OrderTicketType.DELIVERY) {
      throw new BadRequestException('Solo las comandas de domicilio tienen historial de cuenta.');
    }

    this.assertDeliveryWorkflowAccess(order, actor, { allowClaim: true });

    const [refreshEvents, itemEvents, createEvent] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: { entityId: orderId, action: 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.auditLog.findMany({
        where: { entityId: orderId, module: 'orders', action: 'UPDATE_ITEMS' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.auditLog.findFirst({
        where: { entityId: orderId, module: 'orders', action: 'CREATE' },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const snapshots: Array<Array<{ productId: string; quantity: number }>> = [];
    const createItems = this.readAuditItems(createEvent?.newValues);
    if (createItems) snapshots.push(createItems);
    for (const event of itemEvents) {
      const items = this.readAuditItems(event.newValues);
      if (items) snapshots.push(items);
    }

    const productIds = [...new Set(snapshots.flat().map((item) => item.productId))];
    const products = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true } })
      : [];
    const productNames = new Map(products.map((product) => [product.id, product.name]));

    const totalVersions = refreshEvents.length + 1;
    const versions = [
      {
        version: 1,
        receiptType: 'INITIAL',
        status: totalVersions === 1 ? 'ACTIVE' : 'REPLACED',
        generatedAt: order.openedAt.toISOString(),
        summary: 'Creación inicial',
        previousTotal: null as number | null,
        newTotal: refreshEvents[0]
          ? this.readAuditNumber(refreshEvents[0].oldValues, 'previousTotal')
          : Number(order.subtotal),
      },
      ...refreshEvents.map((event, index) => {
        const values = this.readAuditJsonObject(event.newValues);
        const previous = this.readAuditJsonObject(event.oldValues);
        const before = snapshots[index];
        const after = snapshots[index + 1];
        return {
          version: index + 2,
          receiptType: 'UPDATED',
          status: index + 2 === totalVersions ? 'ACTIVE' : 'REPLACED',
          generatedAt: event.createdAt.toISOString(),
          summary: this.describeItemsDiff(before, after, productNames) ?? 'Cambio comercial del pedido',
          previousTotal: this.readAuditNumber(previous, 'previousTotal'),
          newTotal: this.readAuditNumber(values, 'newTotal'),
        };
      }),
    ];

    return { orderId: order.id, orderNumber: order.number, currentVersion: totalVersions, versions };
  }

  private readAuditItems(value: Prisma.JsonValue | null | undefined) {
    const record = this.readAuditJsonObject(value);
    if (!Array.isArray(record.items)) return null;
    const items: Array<{ productId: string; quantity: number }> = [];
    for (const raw of record.items) {
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const entry = raw as Record<string, unknown>;
        if (typeof entry.productId === 'string') {
          items.push({ productId: entry.productId, quantity: Number(entry.quantity ?? 0) });
        }
      }
    }
    return items;
  }

  private readAuditNumber(value: Prisma.JsonValue | Record<string, unknown> | null | undefined, key: string) {
    const record =
      value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const raw = record[key];
    return raw == null || Number.isNaN(Number(raw)) ? null : Number(raw);
  }

  private describeItemsDiff(
    before: Array<{ productId: string; quantity: number }> | undefined,
    after: Array<{ productId: string; quantity: number }> | undefined,
    productNames: Map<string, string>,
  ) {
    if (!before || !after) return null;
    const totals = (list: Array<{ productId: string; quantity: number }>) => {
      const map = new Map<string, number>();
      for (const item of list) map.set(item.productId, (map.get(item.productId) ?? 0) + item.quantity);
      return map;
    };
    const beforeMap = totals(before);
    const afterMap = totals(after);
    const parts: string[] = [];
    for (const [productId, quantity] of afterMap) {
      const previous = beforeMap.get(productId) ?? 0;
      if (quantity > previous) {
        parts.push(`+${quantity - previous} ${productNames.get(productId) ?? 'producto'}`);
      }
    }
    for (const [productId, quantity] of beforeMap) {
      const next = afterMap.get(productId) ?? 0;
      if (next < quantity) {
        parts.push(`-${quantity - next} ${productNames.get(productId) ?? 'producto'}`);
      }
    }
    return parts.length ? parts.join(', ') : null;
  }

  private async resolvePosWaiterAssignment(
    waiterId: string | undefined,
    type: OrderTicketType,
    tableId: string | null | undefined,
    actor: AuthUser,
    client: Prisma.TransactionClient,
    autoAssignSingle = false,
  ) {
    if (waiterId === undefined && !autoAssignSingle) return {};
    if (!this.isPrivilegedOrderOperator(actor)) {
      if (waiterId === undefined) return {};
      throw new ForbiddenException('Solo caja o administración puede asignar un mesero desde POS.');
    }
    if (type !== OrderTicketType.DINE_IN || !tableId) {
      if (waiterId === undefined) return {};
      throw new BadRequestException('Solo se puede asignar un mesero a una comanda de mesa.');
    }
    const eligible = await this.tablesService.findEligibleWaitersForTable(tableId, client);
    const waiter = waiterId === undefined
      ? (eligible.length === 1 ? eligible[0] : null)
      : eligible.find((entry) => entry.id === waiterId);
    if (!waiter) {
      if (waiterId === undefined) return {};
      throw new ConflictException('El mesero ya no está disponible para esta mesa. Actualiza la selección.');
    }
    return {
      assignedWaiterId: waiter.id,
      assignedAt: new Date(),
      waiterNameSnapshot: waiter.fullName,
      waiterAccessNameSnapshot: waiter.accessName,
    };
  }

  async create(dto: CreateOrderTicketDto, actor: AuthUser) {
    const session = await this.getCurrentCashSession();
    const type = (dto.type as OrderTicketType | undefined) ?? OrderTicketType.COUNTER;
    if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
      if (type !== OrderTicketType.DINE_IN) {
        throw new BadRequestException('Meseros solo pueden crear comandas de mesa.');
      }
      await this.tablesService.assertWaiterCanOperateTable(actor, dto.tableId);
    }
    const assignToWaiter = actor.roles.includes('waiter') ? this.getWaiterAssignmentSnapshot(actor) : {};

    // A73: typed against the actual `orderInclude` shape (not the untyped generic default of
    // `ReturnType<typeof this.prisma.orderTicket.create>`, which has no `items` relation at all)
    // so `stripOrderItemsCost()` below can see `items[].product.costPrice` and type-check.
    let order: Prisma.OrderTicketGetPayload<{ include: typeof orderInclude }> | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        order = await this.prisma.$transaction(async (tx) => {
          const table = await this.resolveTableForOrder(tx, dto.tableId, type);
          if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
            await this.tablesService.assertWaiterCanOperateTable(actor, table?.id, tx);
          }
          const posAssignedWaiter = await this.resolvePosWaiterAssignment(
            dto.assignedWaiterId, type, table?.id, actor, tx, true,
          );
          const { items, priceOverrides } = await this.buildOrderItems(tx, dto.items, {
            trustProvidedUnitPrice: this.isPrivilegedOrderOperator(actor),
          });
          const itemsSubtotal = items.reduce((acc, item) => acc.add(item.totalPrice), new Prisma.Decimal(0));
          const deliverySnapshot =
            type === OrderTicketType.DELIVERY
              ? await this.resolveDeliverySnapshot(tx, {
                  orderSubtotal: toNumber(itemsSubtotal),
                  expectedDeliveryFee: dto.expectedDeliveryFee,
                  customerName: dto.customerName,
                  customerPhone: dto.customerPhone,
                  deliveryReference: dto.deliveryReference,
                  latitude: dto.deliveryLatitude,
                  longitude: dto.deliveryLongitude,
                  locationProvider: dto.deliveryLocationProvider,
                  locationPlaceId: dto.deliveryLocationPlaceId,
                  locationFormattedAddress: dto.deliveryLocationFormattedAddress,
                  locationConfidence: dto.deliveryLocationConfidence,
                  locationSource: dto.deliveryLocationProvider,
                })
              : null;
          const subtotal = itemsSubtotal.add(deliverySnapshot?.deliveryFee ?? new Prisma.Decimal(0));
          if (deliverySnapshot) assertExpectedDeliveryFee(dto.expectedDeliveryFee, toNumber(deliverySnapshot.deliveryFee));

          const created = await tx.orderTicket.create({
            data: {
              kitchenServedSnapshot: captureKitchenServedSnapshot([]),
              number: await this.generateOrderNumber(tx, type),
              type,
              tableId: table?.id,
              customerName: dto.customerName?.trim() || null,
              customerPhone: dto.customerPhone?.trim() || null,
              deliveryReference: dto.deliveryReference?.trim() || null,
              deliveryAddressNormalized: deliverySnapshot?.deliveryAddressNormalized ?? null,
              deliveryDestinationProvenance: deliverySnapshot?.deliveryDestinationProvenance ?? null,
              deliveryDestinationRevision: deliverySnapshot ? 1 : 0,
              deliveryLatitude: deliverySnapshot?.deliveryLatitude ?? null,
              deliveryLongitude: deliverySnapshot?.deliveryLongitude ?? null,
              deliveryDistanceKm: deliverySnapshot?.deliveryDistanceKm ?? null,
              deliveryZoneLabel: deliverySnapshot?.deliveryZoneLabel ?? null,
              deliveryFee: deliverySnapshot?.deliveryFee ?? undefined,
              deliveryFeeSuggested: deliverySnapshot?.deliveryFeeSuggested ?? null,
              deliveryFeeEdited: deliverySnapshot?.deliveryFeeEdited ?? false,
              deliveryFeeEditReason: deliverySnapshot?.deliveryFeeEditReason ?? null,
              deliveryPricingStatus: deliverySnapshot?.deliveryPricingStatus ?? null,
              deliveryPricingConfidence: deliverySnapshot?.deliveryPricingConfidence ?? null,
              deliveryPricingBreakdown: deliverySnapshot?.deliveryPricingBreakdown ?? Prisma.JsonNull,
              deliveryCalculationVersion: deliverySnapshot?.deliveryCalculationVersion ?? null,
              deliveryRequiresManualQuote: deliverySnapshot?.deliveryRequiresManualQuote ?? false,
              deliveryRouteProvider: deliverySnapshot?.deliveryRouteProvider ?? null,
              deliveryWeatherProvider: deliverySnapshot?.deliveryWeatherProvider ?? null,
              deliveryGeocodingProvider: deliverySnapshot?.deliveryGeocodingProvider ?? null,
              deliveryEstimatedMinutes: deliverySnapshot?.deliveryEstimatedMinutes ?? null,
              deliveryLocationSource: deliverySnapshot?.deliveryLocationSource ?? null,
              deliveryLocationReceivedAt: deliverySnapshot?.deliveryLocationReceivedAt ?? null,
              deliveryCustomerId: deliverySnapshot?.deliveryCustomerId ?? null,
              deliveryWorkflowStatus:
                type === OrderTicketType.DELIVERY
                  ? DeliveryWorkflowStatus.PENDING_ASSIGNMENT
                  : null,
              deliveryStatusUpdatedAt:
                type === OrderTicketType.DELIVERY ? new Date() : null,
              notes: dto.notes?.trim() || null,
              subtotal,
              cashSessionId: session.id,
              createdById: actor.sub,
              ...assignToWaiter,
              ...posAssignedWaiter,
              items: {
                create: items,
              },
            },
            include: orderInclude,
          });

          if (table) {
            await tx.diningTable.update({
              where: { id: table.id },
              data: { status: DiningTableStatus.OCCUPIED },
            });
          }

          if (deliverySnapshot?.deliveryPricingAuditId) {
            await tx.deliveryPricingAudit.updateMany({
              where: { id: deliverySnapshot.deliveryPricingAuditId, orderTicketId: null },
              data: { orderTicketId: created.id, destinationRevision: created.deliveryDestinationRevision },
            });
          }

          // RULE 1 auditability: the client submitted exactly one of latitude/longitude without
          // its pair. `resolveDeliverySnapshot` already discarded it fail-closed (never combined
          // with the other axis) — this records that it happened instead of it being silently
          // invisible. Never blocks order creation.
          if (deliverySnapshot?.coordinatePairDiscarded) {
            await this.auditService.log(
              {
                userId: actor.sub,
                action: 'DELIVERY_COORDINATE_PAIR_DISCARDED',
                module: 'orders',
                entity: 'order_ticket',
                entityId: created.id,
                result: 'BLOCKED',
                reasonCode: `RULE1_PARTIAL_AXIS_${(deliverySnapshot.coordinatePairDiscardedAxis ?? 'unknown').toUpperCase()}`,
                newValues: {
                  deliveryLatitude: dto.deliveryLatitude,
                  deliveryLongitude: dto.deliveryLongitude,
                },
              },
              tx,
            );
          }

          await this.auditService.log(
            {
              userId: actor.sub,
              action: 'CREATE',
              module: 'orders',
              entity: 'order_ticket',
              entityId: created.id,
              newValues: dto,
            },
            tx,
          );

          await this.auditItemPriceOverrides(tx, actor, created.id, priceOverrides);

          return created;
        }, {
          // The shared PostgreSQL advisory lock serializes numbering across
          // counter, dine-in and delivery orders. Under parallel traffic the
          // default 5s interactive-transaction timeout can expire while queued.
          maxWait: 15_000,
          timeout: 30_000,
        });
        break;
      } catch (error) {
        if (this.isOrderNumberConflict(error) && attempt < 2) {
          continue;
        }
        throw error;
      }
    }

    if (!order) {
      throw new BadRequestException('No fue posible generar un consecutivo único para la comanda.');
    }

    if (order.type === OrderTicketType.DELIVERY) {
      await this.createOperationalAlert({
        type: 'DELIVERY_CREATED',
        module: 'deliveries',
        severity: OperationalAlertSeverity.INFO,
        title: 'Nuevo domicilio abierto',
        message: `${order.number} quedó listo para asignación y seguimiento.`,
        entityType: 'order_ticket',
        entityId: order.id,
        actorId: actor.sub,
      });
    }

    this.realtimeService.publishOrderUpdated({
      entityId: order.id,
      orderType: order.type,
      status: order.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');

    // A73 (CRITICAL, blind red-team finding, live PoC-confirmed): POST /orders returned the raw
    // `orderInclude`-shaped order — including `items[].product.costPrice` — to any caller holding
    // `orders.create` (admin/cashier/supervisor/waiter), none of whom besides admin hold
    // `products.update`. Same gate as findAll()/findOne() (A69/A70).
    return canViewOrderCost(actor.permissions) ? order : this.stripOrderItemsCost(order);
  }

  async createFromCanonicalCheckout(checkoutId: string, actor: AuthUser) {
    const session = await this.getCurrentCashSession();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "order_checkouts" WHERE id = ${checkoutId} FOR UPDATE`;
      const checkout = await tx.orderCheckout.findUnique({
        where: { id: checkoutId },
        include: { orderTicket: { include: orderInclude }, sofiaDraft: true },
      });
      if (!checkout) throw new NotFoundException('No se encontró el checkout canónico.');
      if (checkout.orderTicket) return { order: checkout.orderTicket, replayed: true };
      if (checkout.status !== 'KITCHEN_ELIGIBLE') {
        throw new ConflictException({ code: 'KITCHEN_NOT_ELIGIBLE' });
      }
      if (checkout.fulfillment !== OrderTicketType.DELIVERY && checkout.fulfillment !== OrderTicketType.TAKEAWAY) {
        throw new BadRequestException('Fulfillment no soportado para checkout canónico.');
      }
      if (checkout.source === 'SOFIA') {
        const draft = checkout.sofiaDraft;
        const validBinding =
          draft?.status === 'CONFIRMED' &&
          draft.version === checkout.sofiaDraftVersion &&
          draft.draftHash === checkout.sofiaDraftHash &&
          draft.confirmationHash === checkout.confirmationHash &&
          Boolean(draft.expiresAt && draft.expiresAt.getTime() > Date.now());
        if (!validBinding) throw new ConflictException({ code: 'SOFIA_DRAFT_BINDING_INVALID' });
      }

      const itemSnapshots = this.parseCanonicalCheckoutItems(checkout.itemsSnapshot);
      // `itemSnapshots` are already server-derived from `product.persistedPrice` at draft time
      // by SOFIA's commercial authority (`SofiaService.buildItemsSnapshot`) — never raw client
      // input reachable by `waiter` — and are independently cross-checked below against
      // `checkout.total` (`CHECKOUT_PRICE_CHANGED`), so it is safe and correct to keep trusting
      // them here.
      const { items } = await this.buildOrderItems(tx, itemSnapshots, {
        trustProvidedUnitPrice: true,
      });
      const itemsSubtotal = items.reduce((sum, item) => sum.add(item.totalPrice), new Prisma.Decimal(0));
      const expectedItemsSubtotal = checkout.total.sub(checkout.deliveryFee);
      if (!itemsSubtotal.equals(expectedItemsSubtotal)) {
        throw new ConflictException({ code: 'CHECKOUT_PRICE_CHANGED' });
      }
      const customer = this.readAuditJsonObject(checkout.customerSnapshot);
      const customerName = typeof customer.name === 'string' ? customer.name : null;
      const deliveryAddress = typeof customer.deliveryAddress === 'string' ? customer.deliveryAddress : null;
      if (checkout.fulfillment === OrderTicketType.DELIVERY && !deliveryAddress) {
        throw new ConflictException({ code: 'CHECKOUT_DELIVERY_ADDRESS_REQUIRED' });
      }

      const order = await tx.orderTicket.create({
        data: {
          kitchenServedSnapshot: captureKitchenServedSnapshot([]),
          number: await this.generateOrderNumber(tx, checkout.fulfillment),
          type: checkout.fulfillment,
          customerName,
          customerPhone: null,
          deliveryReference: deliveryAddress,
          deliveryAddressNormalized: deliveryAddress,
          deliveryDestinationProvenance: checkout.fulfillment === OrderTicketType.DELIVERY ? 'CHECKOUT_ADDRESS' : null,
          deliveryDestinationRevision: checkout.fulfillment === OrderTicketType.DELIVERY ? 1 : 0,
          deliveryFee: checkout.deliveryFee,
          deliveryWorkflowStatus:
            checkout.fulfillment === OrderTicketType.DELIVERY
              ? DeliveryWorkflowStatus.PENDING_ASSIGNMENT
              : null,
          deliveryStatusUpdatedAt:
            checkout.fulfillment === OrderTicketType.DELIVERY ? new Date() : null,
          subtotal: checkout.total,
          cashSessionId: session.id,
          createdById: actor.sub,
          notes: `Checkout ${checkout.source}:${checkout.sourceReference}`,
          items: { create: items },
        },
        include: orderInclude,
      });
      const attached = await tx.orderCheckout.updateMany({
        where: { id: checkout.id, version: checkout.version, orderTicketId: null, status: 'KITCHEN_ELIGIBLE' },
        data: { orderTicketId: order.id, status: 'ORDER_CREATED', version: { increment: 1 } },
      });
      if (attached.count !== 1) throw new ConflictException({ code: 'CHECKOUT_ORDER_CONFLICT' });
      await this.auditService.log(
        {
          userId: actor.sub,
          action: 'CREATE_FROM_CANONICAL_CHECKOUT',
          module: 'orders',
          entity: 'order_ticket',
          entityId: order.id,
          result: 'SUCCESS',
          reasonCode: checkout.paymentPreference,
          idempotencyKey: checkout.idempotencyKey,
          newValues: {
            checkoutId: checkout.id,
            source: checkout.source,
            fulfillment: checkout.fulfillment,
            paymentPreference: checkout.paymentPreference,
            itemCount: items.length,
            total: checkout.total.toString(),
          },
        },
        tx,
      );
      return { order, replayed: false };
    });

    this.realtimeService.publishOrderUpdated({
      entityId: result.order.id,
      orderType: result.order.type,
      status: result.order.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('orders');
    return result;
  }

  async update(id: string, dto: UpdateOrderTicketDto, actor: AuthUser) {
    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: {
        table: true,
        createdBy: {
          select: {
            fullName: true,
          },
        },
        assignedWaiter: {
          select: {
            fullName: true,
          },
        },
        assignedRider: {
          select: {
            fullName: true,
          },
        },
      },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    if (
      current.status === OrderTicketStatus.PAID ||
      current.status === OrderTicketStatus.CANCELLED
    ) {
      throw new BadRequestException('Las comandas cerradas no se pueden modificar.');
    }

    this.assertKitchenStatusIsNotChangedOutsideKitchenAuthority(
      current.status,
      dto.status as OrderTicketStatus | undefined,
    );

    this.assertWaiterOrderWriteAccess(current, actor);
    const requestedType = dto.type as OrderTicketType | undefined;
    if (
      requestedType !== undefined &&
      requestedType !== current.type &&
      (requestedType === OrderTicketType.DELIVERY || current.type === OrderTicketType.DELIVERY)
    ) {
      throw new ConflictException({
        code: 'DELIVERY_FULFILLMENT_CHANGE_REQUIRES_GOVERNED_TRANSITION',
      });
    }
    if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
      if (current.type !== OrderTicketType.DINE_IN) {
        throw new BadRequestException('Meseros solo pueden guardar comandas de mesa.');
      }
      await this.tablesService.assertWaiterCanOperateTable(actor, current.tableId, this.prisma);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM order_tickets WHERE id = $1 FOR UPDATE', id);
      const current = await tx.orderTicket.findUniqueOrThrow({ where: { id } });
      if (current.status === OrderTicketStatus.PAID || current.status === OrderTicketStatus.CANCELLED) {
        throw new BadRequestException('Las comandas cerradas no se pueden modificar.');
      }
      this.assertKitchenStatusIsNotChangedOutsideKitchenAuthority(current.status, dto.status as OrderTicketStatus | undefined);
      const access = this.assertWaiterOrderWriteAccess(current, actor);
      const nextType = (dto.type as OrderTicketType | undefined) ?? current.type;
      const nextTableId = dto.tableId === undefined ? current.tableId : dto.tableId || null;
      const table = await this.resolveTableForOrder(tx, nextTableId, nextType, current.id);
      if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
        if (nextType !== OrderTicketType.DINE_IN) {
          throw new BadRequestException('Meseros solo pueden guardar comandas de mesa.');
        }
        await this.tablesService.assertWaiterCanOperateTable(actor, table?.id, tx);
      }
      const posAssignedWaiter = await this.resolvePosWaiterAssignment(
        dto.assignedWaiterId, nextType, table?.id, actor, tx,
      );
      const nextStatus = (dto.status as OrderTicketStatus | undefined) ?? current.status;
      const currentItems = await tx.orderTicketItem.findMany({
        where: { orderTicketId: id },
        select: { totalPrice: true },
      });
      const itemsSubtotal = currentItems.reduce((acc, item) => acc.add(item.totalPrice), new Prisma.Decimal(0));
      const nextReference = dto.deliveryReference === undefined ? current.deliveryReference : dto.deliveryReference;
      const normalizedCurrentReference = current.deliveryReference ? normalizeAddrForCustomer(normalizeAddrForCustomer(current.deliveryReference)) : null;
      const normalizedNextReference = nextReference ? normalizeAddrForCustomer(normalizeAddrForCustomer(nextReference)) : null;
      const sameDestination = normalizedNextReference === normalizedCurrentReference ||
        (normalizedNextReference != null && normalizedCurrentReference != null &&
          classifyReferenceTextChange(normalizedCurrentReference, normalizedNextReference).classification === 'NON_SPATIAL');
      const longitudeProvided = dto.deliveryLongitude !== undefined;
      const latitudeProvided = dto.deliveryLatitude !== undefined;
      const unchangedPair = latitudeProvided && longitudeProvided &&
        current.deliveryLatitude != null && current.deliveryLongitude != null &&
        dto.deliveryLatitude === Number(current.deliveryLatitude) && dto.deliveryLongitude === Number(current.deliveryLongitude);
      const newCoordinateEvidence = (latitudeProvided || longitudeProvided) && !unchangedPair;
      const canonicalCheckout = await tx.orderCheckout.findUnique({ where: { orderTicketId: id }, select: { id: true } });
      if (canonicalCheckout && (nextType !== current.type || nextTableId !== current.tableId || !sameDestination ||
        (dto.customerPhone !== undefined && this.normalizeDeliveryPhone(dto.customerPhone) !== this.normalizeDeliveryPhone(current.customerPhone)) ||
        newCoordinateEvidence)) {
        throw new ConflictException({ code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' });
      }
      const preserveDeliveryQuote = current.type === OrderTicketType.DELIVERY && nextType === current.type &&
        sameDestination && !newCoordinateEvidence;
      let frozenCustomerId = current.deliveryCustomerId;
      const phone = this.normalizeDeliveryPhone(dto.customerPhone === undefined ? current.customerPhone : dto.customerPhone);
      if (preserveDeliveryQuote && !phone && this.normalizeDeliveryPhone(current.customerPhone)) {
        throw new BadRequestException('Los domicilios necesitan un número de teléfono válido.');
      }
      if (preserveDeliveryQuote && phone) {
        const customer = await tx.deliveryCustomer.upsert({
          where: { phone },
          update: {
            fullName: (dto.customerName ?? current.customerName)?.trim() || undefined,
            defaultAddress: nextReference?.trim() || undefined,
            defaultReference: nextReference?.trim() || undefined,
          },
          create: {
            phone, fullName: (dto.customerName ?? current.customerName)?.trim() || null,
            defaultAddress: nextReference?.trim() || null, defaultReference: nextReference?.trim() || null,
          },
        });
        frozenCustomerId = customer.id;
      }
      const deliverySnapshot =
        nextType === OrderTicketType.DELIVERY
          ? preserveDeliveryQuote ? {
              ...current,
              deliveryCustomerId: frozenCustomerId,
              deliveryPricingAuditId: null,
              coordinatePairDiscarded: false,
              coordinatePairDiscardedAxis: null,
            } : await this.resolveDeliverySnapshot(tx, {
              orderSubtotal: toNumber(itemsSubtotal),
              expectedDeliveryFee: dto.expectedDeliveryFee,
              customerName: dto.customerName === undefined ? current.customerName : dto.customerName,
              customerPhone: dto.customerPhone === undefined ? current.customerPhone : dto.customerPhone,
              deliveryReference:
                dto.deliveryReference === undefined ? current.deliveryReference : dto.deliveryReference,
              latitude: dto.deliveryLatitude,
              longitude: dto.deliveryLongitude,
              locationProvider: dto.deliveryLocationProvider,
              locationPlaceId: dto.deliveryLocationPlaceId,
              locationFormattedAddress: dto.deliveryLocationFormattedAddress,
              locationConfidence: dto.deliveryLocationConfidence,
              locationSource: dto.deliveryLocationProvider,
              existing: current,
            })
          : null;
      const oldFee = current.type === OrderTicketType.DELIVERY ? current.deliveryFee : new Prisma.Decimal(0);
      const nextFee = deliverySnapshot?.deliveryFee ?? new Prisma.Decimal(0);
      if (nextType === OrderTicketType.DELIVERY) assertExpectedDeliveryFee(dto.expectedDeliveryFee, toNumber(nextFee));
      const reconciledCurrent = calculateOrderTotal(itemsSubtotal, oldFee, current);
      if (!reconciledCurrent.equals(current.subtotal) && !nextFee.equals(oldFee)) {
        throw new ConflictException({ code: 'FINANCIAL_REVIEW_REQUIRED' });
      }
      // Metadata edits must not silently repair rounding in a historical bill.
      const subtotal = nextFee.equals(oldFee) ? current.subtotal : calculateOrderTotal(itemsSubtotal, nextFee, current);

      const destinationChanged = nextType === OrderTicketType.DELIVERY && !preserveDeliveryQuote;
      const deliveryContactChanged = nextType === OrderTicketType.DELIVERY &&
        this.normalizeDeliveryPhone(dto.customerPhone === undefined ? current.customerPhone : dto.customerPhone) !==
          this.normalizeDeliveryPhone(current.customerPhone);
      const clearLogistics = destinationChanged || deliveryContactChanged ||
        (current.type === OrderTicketType.DELIVERY && nextType !== current.type);
      const result = await tx.orderTicket.updateMany({
        where: {
          id,
          ...(dto.expectedRevision === undefined ? {} : { revision: dto.expectedRevision }),
        },
        data: {
          type: nextType,
          status: nextStatus,
          tableId: table?.id ?? null,
          customerName: dto.customerName === undefined ? undefined : dto.customerName?.trim() || null,
          customerPhone: dto.customerPhone === undefined ? undefined : dto.customerPhone?.trim() || null,
          deliveryReference:
            dto.deliveryReference === undefined ? undefined : dto.deliveryReference?.trim() || null,
          deliveryAddressNormalized: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryAddressNormalized ?? null : null,
          deliveryDestinationProvenance: deliverySnapshot?.deliveryDestinationProvenance ?? null,
          ...(destinationChanged ? { deliveryDestinationRevision: { increment: 1 } } : {}),
          ...(clearLogistics ? {
            deliveryLogisticsLatitude: null,
            deliveryLogisticsLongitude: null,
            deliveryLogisticsReceivedAt: null,
          } : {}),
          deliveryLatitude: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryLatitude ?? null : null,
          deliveryLongitude: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryLongitude ?? null : null,
          deliveryDistanceKm: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryDistanceKm ?? null : null,
          deliveryZoneLabel: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryZoneLabel ?? null : null,
          deliveryFee: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryFee ?? new Prisma.Decimal(0) : new Prisma.Decimal(0),
          deliveryFeeSuggested: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryFeeSuggested ?? null : null,
          deliveryFeeEdited: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryFeeEdited ?? false : false,
          deliveryFeeEditReason: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryFeeEditReason ?? null : null,
          deliveryPricingStatus: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryPricingStatus ?? null : null,
          deliveryPricingConfidence: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryPricingConfidence ?? null : null,
          deliveryPricingBreakdown: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryPricingBreakdown ?? Prisma.JsonNull : Prisma.JsonNull,
          deliveryCalculationVersion: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryCalculationVersion ?? null : null,
          deliveryRequiresManualQuote: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryRequiresManualQuote ?? false : false,
          deliveryRouteProvider: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryRouteProvider ?? null : null,
          deliveryWeatherProvider: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryWeatherProvider ?? null : null,
          deliveryGeocodingProvider: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryGeocodingProvider ?? null : null,
          deliveryEstimatedMinutes: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryEstimatedMinutes ?? null : null,
          deliveryLocationSource: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryLocationSource ?? null : null,
          deliveryLocationReceivedAt:
            nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryLocationReceivedAt ?? null : null,
          deliveryCustomerId: nextType === OrderTicketType.DELIVERY ? deliverySnapshot?.deliveryCustomerId ?? null : null,
          notes: dto.notes === undefined ? undefined : dto.notes?.trim() || null,
          subtotal,
          servedAt:
            nextStatus === OrderTicketStatus.SERVED && !current.servedAt ? new Date() : undefined,
          cancelledAt:
            nextStatus === OrderTicketStatus.CANCELLED && !current.cancelledAt ? new Date() : undefined,
          ...(access.shouldAssign ? this.getWaiterAssignmentSnapshot(actor) : {}),
          ...posAssignedWaiter,
          revision: {
            increment: 1,
          },
        },
      });

      if (!result.count) {
        throw new ConflictException(
          'La comanda cambió mientras la estabas editando. Recárgala antes de guardar de nuevo.',
        );
      }

      if (deliverySnapshot?.deliveryPricingAuditId) {
        await tx.deliveryPricingAudit.updateMany({
          where: { id: deliverySnapshot.deliveryPricingAuditId, orderTicketId: null },
          data: { orderTicketId: id, destinationRevision: current.deliveryDestinationRevision + 1 },
        });
      }

      // RULE 1 auditability (see `create()` for the symmetric check): the client submitted
      // exactly one of latitude/longitude without its pair. `resolveDeliverySnapshot` already
      // discarded it fail-closed (never combined with the other axis) — recorded here instead of
      // being silently invisible. Never blocks the update.
      if (deliverySnapshot?.coordinatePairDiscarded) {
        await this.auditService.log(
          {
            userId: actor.sub,
            action: 'DELIVERY_COORDINATE_PAIR_DISCARDED',
            module: 'orders',
            entity: 'order_ticket',
            entityId: id,
            result: 'BLOCKED',
            reasonCode: `RULE1_PARTIAL_AXIS_${(deliverySnapshot.coordinatePairDiscardedAxis ?? 'unknown').toUpperCase()}`,
            newValues: {
              deliveryLatitude: dto.deliveryLatitude,
              deliveryLongitude: dto.deliveryLongitude,
            },
          },
          tx,
        );
      }

      if (current.tableId && current.tableId !== table?.id) {
        await tx.diningTable.update({
          where: { id: current.tableId },
          data: { status: DiningTableStatus.FREE },
        });
      }

      if (nextStatus === OrderTicketStatus.CANCELLED && (table?.id ?? current.tableId)) {
        await tx.diningTable.update({
          where: { id: table?.id ?? current.tableId! },
          data: { status: DiningTableStatus.FREE },
        });
      } else if (table) {
        await tx.diningTable.update({
          where: { id: table.id },
          data: {
            status:
              nextStatus === OrderTicketStatus.PAYMENT_PENDING
                ? DiningTableStatus.PAYMENT_PENDING
                : DiningTableStatus.OCCUPIED,
          },
        });
      }

      return tx.orderTicket.findUniqueOrThrow({
        where: { id },
        include: orderInclude,
      });
    });

    await this.auditService.log({
      userId: actor.sub,
      action: 'UPDATE',
      module: 'orders',
      entity: 'order_ticket',
      entityId: id,
      oldValues: current,
      newValues: dto,
    });

    this.realtimeService.publishOrderUpdated({
      entityId: updated.id,
      orderType: updated.type,
      status: updated.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');

    // A73 (CRITICAL, blind red-team finding, live PoC-confirmed): PATCH /orders/:id returned the
    // raw `orderInclude`-shaped order — including `items[].product.costPrice` — to any caller
    // holding `orders.update` (admin/cashier/supervisor/waiter), none of whom besides admin hold
    // `products.update`. Same gate as findAll()/findOne() (A69/A70).
    return canViewOrderCost(actor.permissions) ? updated : this.stripOrderItemsCost(updated);
  }

  async replaceItems(id: string, dto: ReplaceOrderTicketItemsDto, actor: AuthUser) {
    const adjustsTotal = dto.desiredTotal !== undefined;
    if (adjustsTotal && !this.isPrivilegedOrderOperator(actor)) {
      throw new ForbiddenException('No tienes permiso para ajustar el total de la comanda.');
    }
    if (adjustsTotal && (dto.expectedRevision === undefined || !dto.adjustmentRequestId?.trim())) {
      throw new BadRequestException('El ajuste requiere la revisión vigente y una identidad de operación.');
    }
    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
        include: {
          createdBy: {
            select: {
              fullName: true,
            },
          },
          assignedWaiter: {
            select: {
              fullName: true,
            },
          },
        },
      });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }
    // Compatibility for older API clients: capture before taking the lock, then
    // compare-and-swap. Versioned clients (including POS/waiter) remain stricter.
    const expectedRevision = dto.expectedRevision ?? current.revision;

    if (
      current.status === OrderTicketStatus.PAID ||
      current.status === OrderTicketStatus.CANCELLED
    ) {
      throw new BadRequestException('Las comandas cerradas no se pueden modificar.');
    }

    const access = this.assertWaiterOrderWriteAccess(current, actor);
    if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
      if (current.type !== OrderTicketType.DINE_IN) {
        throw new BadRequestException('Meseros solo pueden guardar comandas de mesa.');
      }
      await this.tablesService.assertWaiterCanOperateTable(actor, current.tableId, this.prisma);
    }

    const updateResult = await this.prisma.$transaction(async (tx) => {
      // All bill mutations and checkout share this lock before reading financial facts.
      await tx.$queryRawUnsafe('SELECT id FROM order_tickets WHERE id = $1 FOR UPDATE', id);
      const locked = await tx.orderTicket.findUniqueOrThrow({ where: { id } });
      if (locked.status === OrderTicketStatus.PAID || locked.status === OrderTicketStatus.CANCELLED) {
        throw new BadRequestException('Las comandas cerradas no se pueden modificar.');
      }
      this.assertWaiterOrderWriteAccess(locked, actor);
      const adjustmentKey = adjustsTotal
        ? `order-adjustment:${createHash('sha256').update(`${id}:${dto.adjustmentRequestId}`).digest('hex')}`
        : undefined;
      const payloadHash = createHash('sha256').update(JSON.stringify({
        items: dto.items, desiredTotal: dto.desiredTotal, expectedRevision: dto.expectedRevision,
      })).digest('hex');
      if (adjustmentKey) {
        const previous = await tx.auditLog.findFirst({ where: { idempotencyKey: adjustmentKey } });
        if (previous) {
          const metadata = previous.metadata as { payloadHash?: string; revision?: number } | null;
          if (previous.userId !== actor.sub || metadata?.payloadHash !== payloadHash || metadata.revision !== locked.revision) {
            throw new ConflictException('La identidad del ajuste ya fue utilizada o la comanda cambió.');
          }
          return { order: await tx.orderTicket.findUniqueOrThrow({ where: { id }, include: orderInclude }), commercialChanged: false };
        }
      }
      if (locked.revision !== expectedRevision) {
        throw new ConflictException('La comanda cambió. Recárgala antes de guardar de nuevo.');
      }
      const canonicalCheckout = await tx.orderCheckout.findUnique({ where: { orderTicketId: id }, select: { id: true } });
      const whatsappOrder = adjustsTotal
        ? await tx.whatsappDeliveryOrder.findUnique({ where: { orderTicketId: id }, select: { id: true } }) : null;
      const { items, priceOverrides } = await this.buildOrderItems(tx, dto.items, {
        trustProvidedUnitPrice: this.isPrivilegedOrderOperator(actor),
        existingItems: await tx.orderTicketItem.findMany({ where: { orderTicketId: id } }),
      });
      let itemsSubtotal = items.reduce((acc, item) => acc.add(item.totalPrice), new Prisma.Decimal(0));
      const currentOrder = await tx.orderTicket.findUniqueOrThrow({
        where: { id },
        select: {
          id: true,
          type: true,
          customerName: true,
          customerPhone: true,
          deliveryReference: true,
          deliveryCustomerId: true,
          deliveryWorkflowStatus: true,
          assignedRiderId: true,
          assignedRiderAt: true,
          deliveryDispatchedAt: true,
          deliveryDeliveredAt: true,
          deliveryIssueAt: true,
          deliveryLatitude: true,
          deliveryLongitude: true,
          deliveryLocationSource: true,
          deliveryLocationReceivedAt: true,
          deliveryAddressNormalized: true,
          deliveryDistanceKm: true,
          deliveryZoneLabel: true,
          deliveryFee: true,
          deliveryFeeSuggested: true,
          deliveryFeeEdited: true,
          deliveryFeeEditReason: true,
          deliveryPricingStatus: true,
          deliveryPricingConfidence: true,
          deliveryPricingBreakdown: true,
          deliveryCalculationVersion: true,
          deliveryRequiresManualQuote: true,
          deliveryRouteProvider: true,
          deliveryWeatherProvider: true,
          deliveryGeocodingProvider: true,
          deliveryEstimatedMinutes: true,
          items: {
            select: {
              productId: true,
              quantity: true,
              unitPrice: true,
              totalPrice: true,
              notes: true,
              modifiersSnapshot: true,
            },
          },
        },
      });
      const itemsUnchanged = this.areCommercialItemsEqual(
        currentOrder.items.map((item) => ({ ...item, totalPrice: 0 })),
        items.map((item) => ({ ...item, totalPrice: 0 })),
      );
      if (itemsUnchanged) {
        // Preserve historical line snapshots, including their original rounding.
        itemsSubtotal = currentOrder.items.reduce((sum, item) => sum.add(item.totalPrice), new Prisma.Decimal(0));
      }
      const preservedDeliveryFee = currentOrder.type === OrderTicketType.DELIVERY
        ? new Prisma.Decimal(currentOrder.deliveryFee ?? 0) : new Prisma.Decimal(0);
      const adjustment = adjustsTotal
        ? resolveDesiredOrderTotal(itemsSubtotal, preservedDeliveryFee, dto.desiredTotal ?? null)
        : { manualCharge: locked.manualCharge, discount: locked.discount };
      const subtotal = calculateOrderTotal(itemsSubtotal, preservedDeliveryFee, adjustment);
      const adjustmentChanged = !adjustment.manualCharge.equals(locked.manualCharge) || !adjustment.discount.equals(locked.discount);
      if (canonicalCheckout && (!itemsUnchanged || adjustmentChanged || !subtotal.equals(locked.subtotal))) {
        throw new ConflictException({ code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' });
      }
      const explicitlyRepairsSubtotal = adjustsTotal && !subtotal.equals(locked.subtotal);
      if (whatsappOrder && (adjustmentChanged || explicitlyRepairsSubtotal)) {
        throw new ConflictException({ code: 'WHATSAPP_COMMERCIAL_SNAPSHOT_CHANGE_BLOCKED' });
      }
      if (itemsUnchanged && !adjustmentChanged && !explicitlyRepairsSubtotal) {
        await this.auditService.log(
          {
            userId: actor.sub,
            action: 'UPDATE_ITEMS',
            module: 'orders',
            entity: 'order_ticket',
            entityId: id,
            result: 'NO_OP',
            reasonCode: 'ORDER_ITEMS_UNCHANGED',
            newValues: dto,
            idempotencyKey: adjustmentKey,
            metadata: { payloadHash, revision: locked.revision },
          },
          tx,
        );
        return {
          order: await tx.orderTicket.findUniqueOrThrow({
            where: { id },
            include: orderInclude,
          }),
          commercialChanged: false,
        };
      }

      if (!subtotal.greaterThan(0)) {
        throw new BadRequestException('El ajuste no puede dejar la comanda sin importe cobrable.');
      }

      const kitchenProgress = !itemsUnchanged
        ? await this.kitchenProgressAfterEdit(tx, locked, items, expectedRevision) : {};

      const result = await tx.orderTicket.updateMany({
        where: {
          id,
          revision: expectedRevision,
        },
        data: {
          subtotal,
          manualCharge: adjustment.manualCharge,
          discount: adjustment.discount,
          deliveryAddressNormalized:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryAddressNormalized ?? null : null,
          deliveryLatitude:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryLatitude ?? null : null,
          deliveryLongitude:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryLongitude ?? null : null,
          deliveryDistanceKm:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryDistanceKm ?? null : null,
          deliveryZoneLabel:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryZoneLabel ?? null : null,
          deliveryFee:
            currentOrder.type === OrderTicketType.DELIVERY ? preservedDeliveryFee : new Prisma.Decimal(0),
          deliveryFeeSuggested:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryFeeSuggested ?? null : null,
          deliveryFeeEdited:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryFeeEdited ?? false : false,
          deliveryFeeEditReason:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryFeeEditReason ?? null : null,
          deliveryPricingStatus:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryPricingStatus ?? null : null,
          deliveryPricingConfidence:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryPricingConfidence ?? null : null,
          deliveryPricingBreakdown:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryPricingBreakdown ?? Prisma.JsonNull : Prisma.JsonNull,
          deliveryCalculationVersion:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryCalculationVersion ?? null : null,
          deliveryRequiresManualQuote:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryRequiresManualQuote ?? false : false,
          deliveryRouteProvider:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryRouteProvider ?? null : null,
          deliveryWeatherProvider:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryWeatherProvider ?? null : null,
          deliveryGeocodingProvider:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryGeocodingProvider ?? null : null,
          deliveryEstimatedMinutes:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryEstimatedMinutes ?? null : null,
          deliveryLocationSource:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryLocationSource ?? null : null,
          deliveryLocationReceivedAt:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryLocationReceivedAt ?? null : null,
          deliveryCustomerId:
            currentOrder.type === OrderTicketType.DELIVERY ? currentOrder.deliveryCustomerId ?? null : null,
          ...(access.shouldAssign ? this.getWaiterAssignmentSnapshot(actor) : {}),
          ...kitchenProgress,
          revision: {
            increment: 1,
          },
        },
      });

      if (!result.count) {
        throw new ConflictException(
          'La comanda cambió mientras la estabas editando. Recárgala antes de guardar de nuevo.',
        );
      }

      if (!itemsUnchanged) {
        await tx.orderTicketItem.deleteMany({
          where: { orderTicketId: id },
        });

        await tx.orderTicketItem.createMany({
          data: items.map((item) => ({
            orderTicketId: id,
            productId: item.productId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            totalPrice: item.totalPrice,
            notes: item.notes,
            modifiersSnapshot: item.modifiersSnapshot,
          })),
        });
      }

      const updatedOrder = await tx.orderTicket.findUniqueOrThrow({
          where: { id },
          include: orderInclude,
        });

      await this.auditService.log(
        {
          userId: actor.sub,
          action: 'UPDATE_ITEMS',
          module: 'orders',
          entity: 'order_ticket',
          entityId: id,
          oldValues: {
            subtotal: toNumber(locked.subtotal),
            revision: locked.revision,
            manualCharge: toNumber(locked.manualCharge),
            discount: toNumber(locked.discount),
          },
          newValues: {
            subtotal: toNumber(updatedOrder.subtotal),
            revision: updatedOrder.revision,
            items: dto.items,
            manualCharge: toNumber(adjustment.manualCharge),
            discount: toNumber(adjustment.discount),
          },
          idempotencyKey: adjustmentKey,
          metadata: { payloadHash, revision: updatedOrder.revision },
        },
        tx,
      );

      if (!itemsUnchanged) await this.auditItemPriceOverrides(tx, actor, id, priceOverrides);

      let receiptVersion: number | null = null;
      if (updatedOrder.type === OrderTicketType.DELIVERY) {
        const refreshedCount = await tx.auditLog.count({
          where: {
            module: 'orders',
            entity: 'order_ticket',
            entityId: id,
            action: 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED',
          },
        });
        const previousVersion = refreshedCount + 1;
        receiptVersion = previousVersion + 1;
        await this.auditService.log(
          {
            userId: actor.sub,
            action: 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED',
            module: 'orders',
            entity: 'order_ticket',
            entityId: id,
            oldValues: { previousTotal: toNumber(locked.subtotal) },
            newValues: {
              newTotal: toNumber(updatedOrder.subtotal),
              deliveryFee: toNumber(updatedOrder.deliveryFee),
              receiptVersion,
              receiptRegenerated: true,
              message: 'Pedido actualizado. Nueva cuenta generada con total vigente.',
            },
          },
          tx,
        );
        await this.auditService.log(
          {
            userId: actor.sub,
            action: 'DELIVERY_RECEIPT_REPLACED',
            module: 'orders',
            entity: 'order_ticket',
            entityId: id,
            oldValues: { receiptVersion: previousVersion, status: 'REPLACED' },
            newValues: {
              receiptVersion,
              status: 'ACTIVE',
              previousTotal: toNumber(locked.subtotal),
              newTotal: toNumber(updatedOrder.subtotal),
            },
          },
          tx,
        );
      }

      return {
        order: updatedOrder,
        commercialChanged: true,
        receiptVersion,
      };
    });
    const updated = updateResult.order;

    if (updated.type === OrderTicketType.DELIVERY && updateResult.commercialChanged) {
      await this.generateDeliveryReceiptPdf(updated.id, { updated: true, actorId: actor.sub });
      await this.sendUpdatedDeliveryReceiptAfterCommercialChange({
        order: updated,
        actorId: actor.sub,
        previousTotal: current.subtotal,
      });
    }

    this.realtimeService.publishOrderUpdated({
      entityId: updated.id,
      orderType: updated.type,
      status: updated.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');

    // A73 (CRITICAL, blind red-team finding, live PoC-confirmed): PUT /orders/:id/items returned
    // the raw `orderInclude`-shaped order — including `items[].product.costPrice` — to any caller
    // holding `orders.update` (admin/cashier/supervisor/waiter), none of whom besides admin hold
    // `products.update`. Same gate as findAll()/findOne() (A69/A70).
    return canViewOrderCost(actor.permissions) ? updated : this.stripOrderItemsCost(updated);
  }

  private assertWaiterReceiptContext(receipt: { userId: string; orderTicket: {
    id: string; tableId: string | null; cashSessionId: string; type?: OrderTicketType;
  } }, dto: SyncWaiterOrderDto, actor: AuthUser) {
    if (receipt.userId !== actor.sub || receipt.orderTicket.tableId !== (dto.tableId ?? null) ||
      (dto.type === 'TAKEAWAY' && receipt.orderTicket.type !== OrderTicketType.TAKEAWAY) ||
      (dto.type !== 'TAKEAWAY' && receipt.orderTicket.type === OrderTicketType.TAKEAWAY) ||
      (dto.orderId && receipt.orderTicket.id !== dto.orderId)) {
      throw new ConflictException({ code: 'WAITER_SYNC_RECEIPT_CONTEXT_MISMATCH' });
    }
    if (dto.expectedCashSessionId && receipt.orderTicket.cashSessionId !== dto.expectedCashSessionId) {
      throw new ConflictException({ code: 'WAITER_CASH_SESSION_CHANGED' });
    }
  }

  async syncWaiterOrder(dto: SyncWaiterOrderDto, actor: AuthUser) {
    const takeaway = dto.type === 'TAKEAWAY';
    if (takeaway ? (dto.tableId != null || dto.orderId != null || dto.takeOwnership === true ||
      !dto.expectedCashSessionId || (dto.status !== undefined && dto.status !== 'OPEN'))
      : !dto.tableId) {
      throw new BadRequestException('Contexto de comanda de mesero inválido.');
    }
    const cachedReceipt = await this.prisma.waiterOrderSyncReceipt.findUnique({
      where: { clientMutationId: dto.clientMutationId },
      include: {
        orderTicket: {
          include: orderInclude,
        },
      },
    });

    if (cachedReceipt) {
      this.assertWaiterReceiptContext(cachedReceipt, dto, actor);

      // A73 (CRITICAL, blind red-team finding): same gate as the fresh-write paths below — an
      // idempotent replay must not leak `costPrice` any more than the original write did.
      return canViewOrderCost(actor.permissions)
        ? cachedReceipt.orderTicket
        : this.stripOrderItemsCost(cachedReceipt.orderTicket);
    }

    if (takeaway && (!dto.customerName?.trim() || dto.customerName.trim().length > 120)) {
      throw new BadRequestException('El nombre del cliente es obligatorio (máximo 120 caracteres).');
    }

    const session = await this.getCurrentCashSession();
    if (dto.expectedCashSessionId && dto.expectedCashSessionId !== session.id) {
      throw new ConflictException({ code: 'WAITER_CASH_SESSION_CHANGED' });
    }

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const auditSync = async (orderId: string, action: string) => {
          await this.auditService.log({
            userId: actor.sub,
            action,
            module: 'orders',
            entity: 'order_ticket',
            entityId: orderId,
            newValues: {
              tableId: dto.tableId,
              itemCount: dto.items.length,
              status: dto.status ?? 'OPEN',
              clientMutationId: dto.clientMutationId,
            },
          }, tx);
        };
        const existingReceipt = await tx.waiterOrderSyncReceipt.findUnique({
          where: { clientMutationId: dto.clientMutationId },
          include: {
            orderTicket: {
              include: orderInclude,
            },
          },
        });

        if (existingReceipt) {
          this.assertWaiterReceiptContext(existingReceipt, dto, actor);

          return { order: existingReceipt.orderTicket, action: 'SYNC_IDEMPOTENT' as const };
        }

        if (dto.expectedCashSessionId) {
          // Closing cash updates the same row. Hold its shared lock through the
          // write so a verified C1 operation can never be applied under C2.
          const lockedCash = await tx.$queryRawUnsafe<Array<{ id: string; status: CashSessionStatus }>>(
            'SELECT id, status FROM cash_sessions WHERE id = $1 FOR SHARE', dto.expectedCashSessionId);
          if (lockedCash[0]?.id !== session.id || lockedCash[0]?.status !== CashSessionStatus.OPEN) {
            throw new ConflictException({ code: 'WAITER_CASH_SESSION_CHANGED' });
          }
        }

        let current = dto.orderId
          ? await tx.orderTicket.findUnique({
              where: { id: dto.orderId },
              include: {
                table: true,
                createdBy: {
                  select: {
                    fullName: true,
                  },
                },
                assignedWaiter: {
                  select: {
                    fullName: true,
                  },
                },
              },
            })
          : null;

        if (dto.orderId && !current) {
          throw new NotFoundException({ code: 'WAITER_ORDER_NOT_FOUND' });
        }

        if (!current && !takeaway) {
          current = await tx.orderTicket.findFirst({
            where: {
              tableId: dto.tableId,
              status: {
                in: ACTIVE_ORDER_STATUSES,
              },
            },
            include: {
              table: true,
              createdBy: {
                select: {
                  fullName: true,
                },
              },
              assignedWaiter: {
                select: {
                  fullName: true,
                },
              },
            },
            orderBy: { openedAt: 'desc' },
          });
        }

        const observedRevision = dto.expectedRevision ?? current?.revision;
        if (current) {
          await tx.$queryRawUnsafe('SELECT id FROM order_tickets WHERE id = $1 FOR UPDATE', current.id);
          current = await tx.orderTicket.findUniqueOrThrow({
            where: { id: current.id },
            include: {
              table: true,
              createdBy: { select: { fullName: true } },
              assignedWaiter: { select: { fullName: true } },
            },
          });
          if (dto.expectedCashSessionId && current.cashSessionId !== dto.expectedCashSessionId) {
            throw new ConflictException({ code: 'WAITER_CASH_SESSION_CHANGED' });
          }
          if (dto.expectedCashSessionId && (!dto.orderId || current.tableId !== dto.tableId)) {
            throw new ConflictException({ code: 'WAITER_TABLE_WORKSPACE_CHANGED' });
          }
          if (await tx.orderCheckout.findUnique({ where: { orderTicketId: current.id }, select: { id: true } })) {
            throw new ConflictException({ code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' });
          }
          // Check the locked, freshly read ticket: preserve the canonical financial
          // fence and never reinterpret a counter/takeaway ticket as a table order.
          if (current.type !== OrderTicketType.DINE_IN) {
            throw new ConflictException({ code: 'WAITER_TABLE_WORKSPACE_CHANGED' });
          }
          if (observedRevision === undefined || current.revision !== observedRevision) {
            const receipt = await tx.waiterOrderSyncReceipt.findUnique({ where: { clientMutationId: dto.clientMutationId } });
            if (receipt?.userId === actor.sub && receipt.orderTicketId === current.id) {
              return { order: await tx.orderTicket.findUniqueOrThrow({ where: { id: current.id }, include: orderInclude }),
                action: 'SYNC_IDEMPOTENT' as const };
            }
            throw new ConflictException({ code: 'STALE_ORDER_REVISION' });
          }
        }
        const persistedItems = current ? await tx.orderTicketItem.findMany({ where: { orderTicketId: current.id } }) : undefined;
        const { items, priceOverrides } = await this.buildOrderItems(tx, dto.items, {
          trustProvidedUnitPrice: this.isPrivilegedOrderOperator(actor),
          existingItems: persistedItems,
        });
        const productsSubtotal = items.reduce((acc, item) => acc.add(item.totalPrice), new Prisma.Decimal(0));
        const inputsUnchanged = current && persistedItems && this.areCommercialItemsEqual(persistedItems, items);
        const subtotal = current && inputsUnchanged ? current.subtotal : calculateOrderTotal(productsSubtotal, new Prisma.Decimal(0), {
          manualCharge: current?.manualCharge ?? new Prisma.Decimal(0),
          discount: current?.discount ?? new Prisma.Decimal(0),
        });
        if (!inputsUnchanged && !subtotal.greaterThan(0)) {
          throw new BadRequestException('La comanda debe conservar un importe cobrable.');
        }

        if (current) {
          if (
            current.status === OrderTicketStatus.PAID ||
            current.status === OrderTicketStatus.CANCELLED
          ) {
            throw new BadRequestException('Las comandas cerradas no se pueden modificar.');
          }
          const access = this.assertWaiterOrderWriteAccess(current, actor, {
            allowClaim: dto.takeOwnership === true,
          });
          const table = await this.resolveTableForOrder(tx, dto.tableId, OrderTicketType.DINE_IN, current.id);
          await this.tablesService.assertWaiterCanOperateTable(actor, table?.id, tx);
          const nextStatus = (dto.status as OrderTicketStatus | undefined) ?? current.status;
          const kitchenProgress: { status?: OrderTicketStatus; servedAt?: null; kitchenPendingSince?: Date | null;
            kitchenServedSnapshot?: KitchenServedSnapshot } = !inputsUnchanged
            ? await this.kitchenProgressAfterEdit(tx, current, items, observedRevision) : {};
          this.assertKitchenStatusIsNotChangedOutsideKitchenAuthority(
            current.status,
            current.status === OrderTicketStatus.SERVED && kitchenProgress.status === OrderTicketStatus.OPEN
              && dto.status === 'OPEN' ? undefined : dto.status as OrderTicketStatus | undefined,
          );

          const result = await tx.orderTicket.updateMany({
            where: {
              id: current.id,
              revision: observedRevision,
            },
            data: {
              type: OrderTicketType.DINE_IN,
              status: nextStatus,
              tableId: table?.id ?? null,
              customerName: dto.customerName?.trim() || null,
              customerPhone: dto.customerPhone?.trim() || null,
              notes: dto.notes?.trim() || null,
              subtotal,
              servedAt:
                nextStatus === OrderTicketStatus.SERVED && !current.servedAt ? new Date() : undefined,
              ...(access.shouldAssign ? this.getWaiterAssignmentSnapshot(actor) : {}),
              ...kitchenProgress,
              revision: {
                increment: 1,
              },
            },
          });

          if (!result.count) {
            throw new ConflictException(
              'La comanda cambió mientras la estabas editando. Recárgala antes de guardar de nuevo.',
            );
          }

          if (!inputsUnchanged) {
            await tx.orderTicketItem.deleteMany({
              where: { orderTicketId: current.id },
            });

            await tx.orderTicketItem.createMany({
              data: items.map((item) => ({
                orderTicketId: current!.id,
                productId: item.productId,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                totalPrice: item.totalPrice,
                notes: item.notes,
                modifiersSnapshot: item.modifiersSnapshot,
              })),
            });
          }

          const order = await tx.orderTicket.findUniqueOrThrow({
            where: { id: current.id },
            include: orderInclude,
          });

          await tx.waiterOrderSyncReceipt.create({
            data: {
              clientMutationId: dto.clientMutationId,
              userId: actor.sub,
              orderTicketId: order.id,
            },
          });

          await this.auditItemPriceOverrides(tx, actor, order.id, priceOverrides);

          await auditSync(order.id, access.shouldAssign ? 'WAITER_SYNC_CLAIM' : 'WAITER_SYNC_UPDATE');

          return {
            order,
            action: access.shouldAssign ? ('WAITER_SYNC_CLAIM' as const) : ('WAITER_SYNC_UPDATE' as const),
          };
        }

        const type = takeaway ? OrderTicketType.TAKEAWAY : OrderTicketType.DINE_IN;
        const table = await this.resolveTableForOrder(tx, dto.tableId, type);
        if (!takeaway) await this.tablesService.assertWaiterCanOperateTable(actor, table?.id, tx);
        if (
          dto.status === OrderTicketStatus.IN_PREPARATION ||
          dto.status === OrderTicketStatus.SERVED
        ) {
          throw new ConflictException({
            code: 'KITCHEN_TRANSITION_REQUIRES_GOVERNED_ENDPOINT',
          });
        }
        const order = await tx.orderTicket.create({
          data: {
            kitchenServedSnapshot: captureKitchenServedSnapshot([]),
            number: await this.generateOrderNumber(tx, type),
            type,
            status: (dto.status as OrderTicketStatus | undefined) ?? OrderTicketStatus.OPEN,
            tableId: table?.id,
            customerName: dto.customerName?.trim() || null,
            customerPhone: dto.customerPhone?.trim() || null,
            notes: dto.notes?.trim() || null,
            subtotal,
            cashSessionId: session.id,
            createdById: actor.sub,
            ...this.getWaiterAssignmentSnapshot(actor),
            items: {
              create: items,
            },
          },
          include: orderInclude,
        });

        if (table) {
          await tx.diningTable.update({
            where: { id: table.id },
            data: { status: DiningTableStatus.OCCUPIED },
          });
        }

        await tx.waiterOrderSyncReceipt.create({
          data: {
            clientMutationId: dto.clientMutationId,
            userId: actor.sub,
            orderTicketId: order.id,
          },
        });

        await this.auditItemPriceOverrides(tx, actor, order.id, priceOverrides);

        await auditSync(order.id, 'WAITER_SYNC_CREATE');

        return { order, action: 'WAITER_SYNC_CREATE' as const };
      });

      if (actor.roles.includes('waiter')) {
        await this.createOperationalAlert({
          type:
            result.order.status === OrderTicketStatus.PAYMENT_PENDING
              ? 'WAITER_ORDER_READY_FOR_PAYMENT'
              : result.action === 'WAITER_SYNC_CREATE'
                ? 'WAITER_ORDER_CREATED'
                : 'WAITER_ORDER_UPDATED',
          module: 'waiters',
          severity:
            result.order.status === OrderTicketStatus.PAYMENT_PENDING
              ? OperationalAlertSeverity.WARNING
              : OperationalAlertSeverity.INFO,
          title:
            result.order.status === OrderTicketStatus.PAYMENT_PENDING
              ? 'Comanda lista para cobro'
              : result.action === 'WAITER_SYNC_CREATE'
                ? 'Nueva comanda tomada'
                : 'Comanda actualizada',
          message:
            result.order.status === OrderTicketStatus.PAYMENT_PENDING
              ? `${result.order.number} quedó lista para cobro desde meseros.`
              : result.action === 'WAITER_SYNC_CREATE'
                ? `${result.order.number} quedó abierta desde el panel de meseros.`
                : `${result.order.number} registró cambios desde el panel de meseros.`,
          entityType: 'order_ticket',
          entityId: result.order.id,
          actorId: actor.sub,
          metadata: {
            action: result.action,
            orderStatus: result.order.status,
            tableId: dto.tableId,
          },
        });
      }

      this.realtimeService.publishOrderUpdated({
        entityId: result.order.id,
        orderType: result.order.type,
        status: result.order.status,
        actorId: actor.sub,
      });
      this.realtimeService.publishOperationalRefresh('all');
      // A73 (CRITICAL, blind red-team finding, live PoC-confirmed): POST /orders/waiter-sync
      // returned the raw `orderInclude`-shaped order — including `items[].product.costPrice` — to
      // any caller holding `orders.create` (admin/cashier/supervisor/waiter), none of whom besides
      // admin hold `products.update`. Same gate as findAll()/findOne() (A69/A70).
      return canViewOrderCost(actor.permissions) ? result.order : this.stripOrderItemsCost(result.order);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        Array.isArray(error.meta?.target) &&
        error.meta.target.includes('client_mutation_id')
      ) {
        const receipt = await this.prisma.waiterOrderSyncReceipt.findUniqueOrThrow({
          where: { clientMutationId: dto.clientMutationId },
          include: {
            orderTicket: {
              include: orderInclude,
            },
          },
        });
        this.assertWaiterReceiptContext(receipt, dto, actor);
        return canViewOrderCost(actor.permissions)
          ? receipt.orderTicket
          : this.stripOrderItemsCost(receipt.orderTicket);
      }

      throw error;
    }
  }

  async claim(id: string, dto: ClaimOrderTicketDto, actor: AuthUser) {
    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: {
        createdBy: {
          select: {
            fullName: true,
          },
        },
        assignedWaiter: {
          select: {
            fullName: true,
          },
        },
      },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    if (
      current.status === OrderTicketStatus.PAID ||
      current.status === OrderTicketStatus.CANCELLED
    ) {
      throw new BadRequestException('Las comandas cerradas no se pueden reclamar.');
    }

    if (current.assignedWaiterId && current.assignedWaiterId !== actor.sub) {
      throw new ConflictException(`La comanda la atiende ${this.getEffectiveOrderOwnerName(current)}.`);
    }

    if (current.assignedWaiterId === actor.sub) {
      const alreadyOwned = await this.prisma.orderTicket.findUniqueOrThrow({
        where: { id },
        include: orderInclude,
      });
      // A73 (CRITICAL, blind red-team finding): same gate as the fresh-claim path below.
      return canViewOrderCost(actor.permissions) ? alreadyOwned : this.stripOrderItemsCost(alreadyOwned);
    }

    if (actor.roles.includes('waiter') && !this.isPrivilegedOrderOperator(actor)) {
      if (current.type !== OrderTicketType.DINE_IN) {
        throw new BadRequestException('Meseros solo pueden reclamar comandas de mesa.');
      }
      await this.tablesService.assertWaiterCanOperateTable(actor, current.tableId, this.prisma);
    }

    const claimed = await this.prisma.orderTicket.update({
      where: { id },
      data: {
        ...this.getWaiterAssignmentSnapshot(actor),
        revision: {
          increment: 1,
        },
      },
      include: orderInclude,
    });

    await this.auditService.log({
      userId: actor.sub,
      action: 'CLAIM',
      module: 'orders',
      entity: 'order_ticket',
      entityId: id,
      oldValues: {
        assignedWaiterId: current.assignedWaiterId,
      },
      newValues: {
        assignedWaiterId: actor.sub,
        reason: dto.reason?.trim() || null,
      },
    });

    await this.createOperationalAlert({
      type: 'WAITER_ORDER_CLAIMED',
      module: 'waiters',
      severity: OperationalAlertSeverity.INFO,
      title: 'Comanda reasignada',
      message: `${claimed.number} quedó a cargo de ${actor.fullName}.`,
      entityType: 'order_ticket',
      entityId: claimed.id,
      actorId: actor.sub,
      metadata: {
        previousWaiterId: current.assignedWaiterId,
        currentWaiterId: actor.sub,
      },
    });

    this.realtimeService.publishOrderUpdated({
      entityId: claimed.id,
      orderType: claimed.type,
      status: claimed.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');
    // A73 (CRITICAL, blind red-team finding): POST /orders/:id/claim returned the raw
    // `orderInclude`-shaped order — including `items[].product.costPrice` — to any caller holding
    // `orders.update` (admin/cashier/supervisor/waiter), none of whom besides admin hold
    // `products.update`. Same gate as findAll()/findOne() (A69/A70).
    return canViewOrderCost(actor.permissions) ? claimed : this.stripOrderItemsCost(claimed);
  }

  async findDeliveryRiders() {
    return this.prisma.user.findMany({
      where: { isActive: true, roles: { some: { role: { name: 'delivery' } } } },
      select: { id: true, fullName: true },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    });
  }

  private async transitionDeliveryWorkflow(command: TransitionDeliveryWorkflowCommand) {
    try {
      return await this.deliveryWorkflow.transition(command);
    } catch (error) {
      if (!(error instanceof DeliveryWorkflowError)) throw error;
      const response = { code: error.code };
      switch (error.code) {
        case 'DELIVERY_WORKFLOW_NOT_FOUND':
          throw new NotFoundException(response);
        case 'INVALID_DELIVERY_WORKFLOW_COMMAND':
        case 'NOT_DELIVERY_FULFILLMENT':
          throw new BadRequestException(response);
        default:
          throw new ConflictException(response);
      }
    }
  }

  async assignDeliveryRider(id: string, dto: AssignDeliveryRiderDto, actor: AuthUser) {
    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: {
        assignedRider: {
          select: {
            fullName: true,
          },
        },
      },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    this.assertDeliveryOrder(current);

    const rider = await this.prisma.user.findUnique({
      where: { id: dto.riderId },
      include: {
        roles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!rider || !rider.isActive || !rider.roles.some(({ role }) => role.name === 'delivery')) {
      throw new BadRequestException('Selecciona un domiciliario activo y válido.');
    }

    const transition = await this.transitionDeliveryWorkflow({
      orderTicketId: id,
      expectedVersion: current.deliveryWorkflowVersion,
      toStatus: DeliveryWorkflowStatus.ASSIGNED,
      assignedRiderId: rider.id,
      actorId: actor.sub,
      reasonCode: 'DELIVERY_RIDER_ASSIGNED',
      idempotencyKey: `delivery:assign:${id}:${current.deliveryWorkflowVersion}:${rider.id}`,
      sanitizedMetadata: {
        previousAssignedRiderId: current.assignedRiderId,
        assignedRiderId: rider.id,
        notes: this.sanitizeDeliveryWorkflowNote(dto.notes),
      },
    });
    const reconciled = await this.reconcileDeliveryWorkflowConsequences({
      orderTicketId: id,
      workflowVersion: transition.version,
    });
    const assigned =
      reconciled?.order ??
      (await this.prisma.orderTicket.findUniqueOrThrow({ where: { id }, include: orderInclude }));
    this.realtimeService.publishDeliveryWorkflowUpdated({
      entityId: assigned.id,
      workflowStatus: assigned.deliveryWorkflowStatus ?? DeliveryWorkflowStatus.ASSIGNED,
      actorId: actor.sub,
    });
    this.realtimeService.publishOrderUpdated({
      entityId: assigned.id,
      orderType: assigned.type,
      status: assigned.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');
    // A73 (CRITICAL, blind red-team finding): POST /orders/:id/assign-rider (and its /assign-
    // delivery alias) returned the raw `orderInclude`-shaped order — including
    // `items[].product.costPrice` — to any caller holding `delivery.assign`
    // (admin/cashier/supervisor), none of whom besides admin hold `products.update`. Same gate as
    // findAll()/findOne() (A69/A70).
    return canViewOrderCost(actor.permissions) ? assigned : this.stripOrderItemsCost(assigned);
  }

  async claimDelivery(id: string, dto: ClaimOrderTicketDto, actor: AuthUser) {
    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: {
        assignedRider: {
          select: {
            fullName: true,
          },
        },
      },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    this.assertDeliveryOrder(current);
    const access = this.assertDeliveryWorkflowAccess(current, actor, {
      allowClaim: true,
    });

    if (current.assignedRiderId === actor.sub) {
      const alreadyOwned = await this.prisma.orderTicket.findUniqueOrThrow({
        where: { id },
        include: orderInclude,
      });
      // A73 (CRITICAL, blind red-team finding): same gate as assignDeliveryRider() below (which
      // this method delegates to for the fresh-claim path) — an already-owned-delivery replay must
      // not leak `costPrice` any more than a fresh assignment would.
      return canViewOrderCost(actor.permissions) ? alreadyOwned : this.stripOrderItemsCost(alreadyOwned);
    }

    if (!access.shouldAssignToActor) {
      throw new ConflictException(
        current.assignedRider?.fullName
          ? `El domicilio ya está asignado a ${current.assignedRider.fullName}.`
          : 'El domicilio ya está asignado a otro domiciliario.',
      );
    }

    return this.assignDeliveryRider(
      id,
      {
        riderId: actor.sub,
        notes: dto.reason?.trim() || undefined,
      },
      actor,
    );
  }

  private async reconcileDeliveryWorkflowConsequences(input: {
    orderTicketId: string;
    workflowVersion: number;
  }) {
    const result = await this.prisma.$transaction(async (tx) => {
      const event = await tx.deliveryWorkflowEvent.findUnique({
        where: {
          orderTicketId_version: {
            orderTicketId: input.orderTicketId,
            version: input.workflowVersion,
          },
        },
      });
      if (!event) return null;

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`delivery-workflow-consequences:${event.id}`}, 0))
      `;

      const order = await tx.orderTicket.findUniqueOrThrow({
        where: { id: input.orderTicketId },
        include: orderInclude,
      });
      const metadata = this.readDeliveryWorkflowMetadata(event.sanitizedMetadata);
      const notes = metadata.notes;
      let effectiveOrder = order;
      if (notes && !String(order.notes ?? '').split('\n').includes(notes)) {
        effectiveOrder = await tx.orderTicket.update({
          where: { id: order.id },
          data: { notes: [order.notes, notes].filter(Boolean).join('\n') },
          include: orderInclude,
        });
      }

      let deliveryIssueId: string | null = null;
      if (event.toStatus === DeliveryWorkflowStatus.ISSUE) {
        const issueType = metadata.issueType;
        const issue = await tx.deliveryIssue.upsert({
          where: {
            orderTicketId_idempotencyKey: {
              orderTicketId: order.id,
              idempotencyKey: `delivery-issue:${order.id}:${event.version}`,
            },
          },
          update: {},
          create: {
            orderTicketId: order.id,
            idempotencyKey: `delivery-issue:${order.id}:${event.version}`,
            issueType,
            summary: this.buildDeliveryIssueSummary(issueType, notes),
            details: notes,
            reportedById: event.actorId ?? effectiveOrder.createdById,
          },
        });
        deliveryIssueId = issue.id;
      }

      if (event.toStatus === DeliveryWorkflowStatus.DELIVERED) {
        await tx.deliveryIssue.updateMany({
          where: { orderTicketId: order.id, status: DeliveryIssueStatus.OPEN },
          data: {
            status: DeliveryIssueStatus.RESOLVED,
            resolvedById: event.actorId,
            resolvedAt: event.createdAt,
            version: { increment: 1 },
          },
        });
      }

      const consequenceKey = `delivery:workflow:event:${event.id}`;
      const isRiderAssignment = event.toStatus === DeliveryWorkflowStatus.ASSIGNED;
      const auditAction = isRiderAssignment
        ? 'ASSIGN_DELIVERY_RIDER'
        : 'UPDATE_DELIVERY_WORKFLOW';
      const existingAudit = await tx.auditLog.findFirst({
        where: { idempotencyKey: consequenceKey, action: auditAction },
      });
      if (!existingAudit) {
        await this.auditService.log(
          {
            userId: event.actorId ?? undefined,
            action: auditAction,
            module: 'orders',
            entity: 'order_ticket',
            entityId: order.id,
            idempotencyKey: consequenceKey,
            oldValues: {
              deliveryWorkflowStatus: event.fromStatus,
              ...(isRiderAssignment
                ? {
                    assignedRiderId:
                      event.sanitizedMetadata &&
                      typeof event.sanitizedMetadata === 'object' &&
                      !Array.isArray(event.sanitizedMetadata) &&
                      'previousAssignedRiderId' in event.sanitizedMetadata
                        ? event.sanitizedMetadata.previousAssignedRiderId
                        : null,
                  }
                : {}),
            },
            newValues: {
              status: effectiveOrder.status,
              deliveryWorkflowStatus: event.toStatus,
              assignedRiderId: effectiveOrder.assignedRiderId,
              ...(isRiderAssignment
                ? { assignedRiderName: effectiveOrder.assignedRider?.fullName ?? null }
                : {}),
              notes,
              workflowVersion: event.version,
            },
          },
          tx,
        );
      }

      const alertType =
        event.toStatus === DeliveryWorkflowStatus.ASSIGNED
          ? 'DELIVERY_ASSIGNED'
          : event.toStatus === DeliveryWorkflowStatus.IN_TRANSIT
          ? 'DELIVERY_IN_TRANSIT'
          : event.toStatus === DeliveryWorkflowStatus.DELIVERED
            ? 'DELIVERY_DELIVERED'
            : event.toStatus === DeliveryWorkflowStatus.ISSUE
              ? 'DELIVERY_ISSUE'
              : 'DELIVERY_WORKFLOW_UPDATED';
      let alert = await tx.operationalAlert.findFirst({
        where: {
          type: alertType,
          module: 'deliveries',
          entityType: 'order_ticket',
          entityId: order.id,
          metadata: { path: ['deliveryWorkflowEventId'], equals: event.id },
        },
      });
      if (!alert) {
        alert = await tx.operationalAlert.create({
          data: {
            type: alertType,
            module: 'deliveries',
            severity:
              event.toStatus === DeliveryWorkflowStatus.ISSUE
                ? OperationalAlertSeverity.CRITICAL
                : OperationalAlertSeverity.INFO,
            title:
              event.toStatus === DeliveryWorkflowStatus.ASSIGNED
                ? 'Domicilio asignado'
                : event.toStatus === DeliveryWorkflowStatus.IN_TRANSIT
                ? 'Domicilio en camino'
                : event.toStatus === DeliveryWorkflowStatus.DELIVERED
                  ? 'Domicilio entregado'
                  : event.toStatus === DeliveryWorkflowStatus.ISSUE
                    ? 'Domicilio con novedad'
                    : 'Flujo de delivery actualizado',
            message:
              event.toStatus === DeliveryWorkflowStatus.ASSIGNED
                ? `${effectiveOrder.number} fue asignado a ${effectiveOrder.assignedRider?.fullName ?? 'un domiciliario'}.`
                : event.toStatus === DeliveryWorkflowStatus.IN_TRANSIT
                ? `${effectiveOrder.number} salió a entrega.`
                : event.toStatus === DeliveryWorkflowStatus.DELIVERED
                  ? `${effectiveOrder.number} fue marcado como entregado.`
                  : event.toStatus === DeliveryWorkflowStatus.ISSUE
                    ? `${effectiveOrder.number} quedó con una novedad operativa.`
                    : `${effectiveOrder.number} actualizó su estado de reparto.`,
            entityType: 'order_ticket',
            entityId: order.id,
            actorId: event.actorId,
            deliveryIssueId,
            metadata: {
              deliveryWorkflowEventId: event.id,
              workflowVersion: event.version,
              workflowStatus: event.toStatus,
              ...(isRiderAssignment
                ? {
                    riderId: effectiveOrder.assignedRiderId,
                    riderName: effectiveOrder.assignedRider?.fullName ?? null,
                  }
                : {}),
              notesPresent: Boolean(notes),
              issueType: metadata.issueType,
            },
          },
        });
      }

      const resolvedAlerts =
        event.toStatus === DeliveryWorkflowStatus.DELIVERED
          ? await this.resolveOperationalAlertsInTransaction(tx, {
              module: 'deliveries',
              entityType: 'order_ticket',
              entityId: order.id,
              types: ['DELIVERY_ISSUE', 'DELIVERY_LOCATION_RECEIVED', 'DELIVERY_ASSIGNED', 'DELIVERY_IN_TRANSIT'],
              resolvedById: event.actorId,
            })
          : [];

      return { order: effectiveOrder, event, alert, resolvedAlerts };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

    if (!result) return null;
    await this.enqueueDeliveryWorkflowNotification(result);
    this.publishOperationalAlert(result.alert);
    for (const alert of result.resolvedAlerts) {
      this.publishOperationalAlert({ ...alert, status: OperationalAlertStatus.RESOLVED });
    }
    return result;
  }

  async reconcilePendingDeliveryWorkflowConsequences(limit = 25): Promise<number> {
    const boundedLimit = Math.max(1, Math.min(limit, 100));
    const now = new Date();
    // Never let reconciliation resurrect old notifications from before the
    // tightly scoped rollout. Historical audit/alert recovery remains separate.
    const notificationCutoff = orderNoticeRolloutAllows(now, now)
      ? new Date(Math.max(Date.parse(process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT!), now.getTime() - 15 * 60_000))
      : new Date('9999-01-01T00:00:00.000Z');
    const candidates = await this.prisma.$queryRaw<Array<{
      orderTicketId: string;
      version: number;
    }>>`
      SELECT
        event.order_ticket_id AS "orderTicketId",
        event.version
      FROM delivery_workflow_events event
      WHERE NOT EXISTS (
        SELECT 1
        FROM audit_logs audit
        WHERE audit.idempotency_key = CONCAT('delivery:workflow:event:', event.id)
      ) OR (
        event.to_status::text = 'IN_TRANSIT'
        AND event.created_at >= ${notificationCutoff}
        AND NOT EXISTS (
          SELECT 1
          FROM notification_intents notification
          WHERE notification.aggregate_type IN ('DELIVERY_WORKFLOW_EVENT', 'ORDER_CUSTOMER_NOTIFICATION')
            AND notification.aggregate_id = event.order_ticket_id
            AND notification.event_type = 'IN_TRANSIT'
            AND notification.channel = 'WHATSAPP'
            AND notification.purpose = 'SERVICE'
        )
      )
      ORDER BY event.created_at ASC
      LIMIT ${boundedLimit}
    `;

    let completed = 0;
    for (const candidate of candidates) {
      const reconciled = await this.reconcileDeliveryWorkflowConsequences({
        orderTicketId: candidate.orderTicketId,
        workflowVersion: candidate.version,
      });
      if (reconciled) completed += 1;
    }
    return completed;
  }

  private async enqueueDeliveryWorkflowNotification(result: {
    event: {
      id: string;
      toStatus: DeliveryWorkflowStatus;
      version: number;
      createdAt: Date;
    };
    order: {
      id: string;
      number: string;
      customerName?: string | null;
    };
  }): Promise<void> {
    const message = this.deliveryWorkflowCustomerMessage(result.event.toStatus, result.order.number, result.order.customerName);
    // Scope is strictly operator order-ready/delivery-dispatch, not status
    // marketing or Sofia; only actual IN_TRANSIT evidence can stage a dispatch.
    if (!message || message.eventType !== 'IN_TRANSIT' || !orderNoticeRolloutAllows(result.event.createdAt)) return;
    await this.prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${result.order.id} FOR UPDATE`;
    const existing = await tx.notificationIntent.findUnique({
      where: { aggregateType_sourceEventId_channel_purpose: {
        aggregateType: 'DELIVERY_WORKFLOW_EVENT', sourceEventId: result.event.id, channel: 'WHATSAPP', purpose: 'SERVICE',
      } },
      select: { id: true, aggregateId: true, aggregateVersion: true, eventType: true },
    });
    if (existing) {
      if (existing.aggregateId !== result.order.id || existing.aggregateVersion !== result.event.version
        || existing.eventType !== message.eventType) {
        throw new ConflictException({ code: 'NOTIFICATION_EVENT_IDENTITY_CONFLICT' });
      }
      return;
    }
    const priorDeparture = await tx.notificationIntent.findFirst({ where: {
      aggregateType: { in: ['ORDER_CUSTOMER_NOTIFICATION', 'DELIVERY_WORKFLOW_EVENT'] },
      aggregateId: result.order.id, eventType: 'IN_TRANSIT', channel: 'WHATSAPP', purpose: 'SERVICE',
    }, select: { id: true } });
    if (priorDeparture) return;
    const binding = await tx.orderTicket.findUnique({
      where: { id: result.order.id },
      select: {
        customerPhone: true, createdAt: true,
        whatsappDeliveryOrder: { select: { conversationId: true } },
        orderCheckout: {
          select: {
            customerId: true,
            sofiaDraft: { select: { conversationId: true } },
          },
        },
      },
    });
    // Pilot mode stays single-recipient; commercial staging requires an independently
    // signed account grant at dispatch, and still requires canonical inbound evidence.
    if (!isOperationalOrderNoticeRecipient(binding?.customerPhone)) return;
    if (commercialOrderNoticeMode() && (!binding || !orderCreatedWithinNoticeRollout(binding.createdAt))) return;
    const recipient = await resolveTransactionalRecipient(tx, {
      conversationIds: [binding?.whatsappDeliveryOrder?.conversationId,
        binding?.orderCheckout?.sofiaDraft?.conversationId].filter((id): id is string => Boolean(id)),
      customerId: binding?.orderCheckout?.customerId ?? null,
      phone: binding?.customerPhone ?? null,
    }, false, commercialOrderNoticeMode());
    const usage = result.event.toStatus === DeliveryWorkflowStatus.IN_TRANSIT ? { usage: 'deliveryDispatch' } : {};
    const bodyHash = createHash('sha256').update(message.body).digest('hex');
    await this.notificationOutbox.enqueue({
      eventType: message.eventType,
      sourceEventId: result.event.id,
      aggregateType: 'DELIVERY_WORKFLOW_EVENT',
      aggregateId: result.order.id,
      aggregateVersion: result.event.version,
      customerId: recipient.allowed ? recipient.customerId : null,
      conversationId: recipient.allowed ? recipient.conversationId : null,
      channel: CustomerConsentChannel.WHATSAPP,
      purpose: CustomerConsentPurpose.SERVICE,
      factEnvelope: recipient.allowed
        ? {
            ...usage,
            orderNumber: result.order.number,
            workflowStatus: result.event.toStatus,
            conversationId: recipient.conversationId,
            accountId: recipient.accountId,
            recipientIdentityHash: recipient.recipientIdentityHash,
            expectedConversationVersion: recipient.expectedConversationVersion,
            body: message.body,
            bodyHash,
          }
        : {
            ...usage,
            orderNumber: result.order.number,
            workflowStatus: result.event.toStatus,
            notificationBindingAvailable: false,
          },
      policyOutcome: recipient.allowed ? 'ALLOWED' : 'SUPPRESSED',
      policyReason: recipient.allowed ? null : recipient.reasonCode,
      expiresAt: new Date(result.event.createdAt.getTime() + 24 * 60 * 60 * 1_000),
    }, new Date(), tx);
    });
  }

  private deliveryWorkflowCustomerMessage(
    status: DeliveryWorkflowStatus,
    orderNumber: string,
    customerName?: string | null,
  ): { eventType: string; body: string } | null {
    if (status === DeliveryWorkflowStatus.ASSIGNED) {
      return { eventType: 'DELIVERY_ASSIGNED', body: `Tu pedido ${orderNumber} fue asignado para entrega.` };
    }
    if (status === DeliveryWorkflowStatus.IN_TRANSIT) {
      return { eventType: 'IN_TRANSIT', body: deliveryOnTheWayMessage(customerName) };
    }
    if (status === DeliveryWorkflowStatus.DELIVERED) {
      return { eventType: 'DELIVERED', body: `Tu pedido ${orderNumber} fue marcado como entregado.` };
    }
    if (status === DeliveryWorkflowStatus.ISSUE) {
      return {
        eventType: 'DELIVERY_PROBLEM',
        body: `Tu pedido ${orderNumber} requiere revisión del equipo de entrega.`,
      };
    }
    return null;
  }

  private sanitizeDeliveryWorkflowNote(value: string | undefined): string | null {
    if (value === undefined) return null;
    const note = value.trim();
    if (!note) return null;
    const hasControlCharacters = Array.from(note).some((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && character !== '\n' && character !== '\r' && character !== '\t') || code === 127;
    });
    if (note.length > 1_000 || hasControlCharacters) {
      throw new BadRequestException({ code: 'INVALID_DELIVERY_WORKFLOW_NOTE' });
    }
    return note;
  }

  private readDeliveryWorkflowMetadata(value: Prisma.JsonValue | null): {
    notes: string | null;
    issueType: DeliveryIssueType;
  } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { notes: null, issueType: DeliveryIssueType.OTHER };
    }
    const noteValue = 'notes' in value ? value.notes : null;
    const issueValue = 'issueType' in value ? value.issueType : null;
    const notes = typeof noteValue === 'string'
      ? this.sanitizeDeliveryWorkflowNote(noteValue)
      : null;
    const issueType = typeof issueValue === 'string'
      && Object.values(DeliveryIssueType).includes(issueValue as DeliveryIssueType)
      ? issueValue as DeliveryIssueType
      : DeliveryIssueType.OTHER;
    return { notes, issueType };
  }

  async updateDeliveryWorkflow(id: string, dto: UpdateDeliveryWorkflowDto, actor: AuthUser) {
    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
      include: {
        assignedRider: {
          select: {
            fullName: true,
          },
        },
      },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    this.assertDeliveryOrder(current);
    const access = this.assertDeliveryWorkflowAccess(current, actor, {
      allowClaim: dto.workflowStatus === 'ASSIGNED',
    });

    const nextStatus = dto.workflowStatus as DeliveryWorkflowStatus;
    if (
      (nextStatus === DeliveryWorkflowStatus.IN_TRANSIT ||
        nextStatus === DeliveryWorkflowStatus.DELIVERED ||
        nextStatus === DeliveryWorkflowStatus.ISSUE) &&
      !current.assignedRiderId &&
      !access.shouldAssignToActor &&
      !this.isPrivilegedOrderOperator(actor)
    ) {
      throw new ConflictException('Asigna un domiciliario antes de cambiar el estado del reparto.');
    }

    const transition = await this.transitionDeliveryWorkflow({
      orderTicketId: id,
      expectedVersion: current.deliveryWorkflowVersion,
      toStatus: nextStatus,
      assignedRiderId: nextStatus === DeliveryWorkflowStatus.PENDING_ASSIGNMENT
        ? null
        : access.shouldAssignToActor ? actor.sub : undefined,
      actorId: actor.sub,
      reasonCode: `DELIVERY_WORKFLOW_${nextStatus}`,
      idempotencyKey: `delivery:status:${id}:${current.deliveryWorkflowVersion}:${nextStatus}`,
      sanitizedMetadata: {
        notes: this.sanitizeDeliveryWorkflowNote(dto.notes),
        issueType: dto.issueType ?? null,
      },
    });
    const reconciled = await this.reconcileDeliveryWorkflowConsequences({
      orderTicketId: id,
      workflowVersion: transition.version,
    });
    const updated =
      reconciled?.order ??
      (await this.prisma.orderTicket.findUniqueOrThrow({ where: { id }, include: orderInclude }));

    this.realtimeService.publishDeliveryWorkflowUpdated({
      entityId: updated.id,
      workflowStatus: nextStatus,
      actorId: actor.sub,
    });
    this.realtimeService.publishOrderUpdated({
      entityId: updated.id,
      orderType: updated.type,
      status: updated.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');
    // A73 (CRITICAL, blind red-team finding): POST /orders/:id/delivery-workflow (and its PATCH
    // /orders/:id/delivery-status alias) returned the raw `orderInclude`-shaped order — including
    // `items[].product.costPrice` — to any caller holding `delivery.update`
    // (admin/cashier/supervisor/delivery), none of whom besides admin hold `products.update`. Same
    // gate as findAll()/findOne() (A69/A70).
    return canViewOrderCost(actor.permissions) ? updated : this.stripOrderItemsCost(updated);
  }

  async checkout(id: string, dto: CheckoutOrderTicketDto, actorId: string, viewerPermissions?: string[]) {
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM order_tickets WHERE id = $1 FOR UPDATE', id);
      const current = await tx.orderTicket.findUnique({
        where: { id },
        include: {
          table: true,
          items: true,
          orderCheckout: {
            include: {
              paymentIntents: {
                where: { status: PaymentIntentStatus.SUCCEEDED },
                orderBy: { completedAt: 'desc' },
              },
            },
          },
        },
      });

      if (!current) {
        throw new NotFoundException('No se encontró la comanda.');
      }

      if (
        current.status === OrderTicketStatus.PAID ||
        current.status === OrderTicketStatus.CANCELLED
      ) {
        throw new BadRequestException('La comanda ya está cerrada.');
      }

      if (!current.items.length) {
        throw new BadRequestException('La comanda no tiene productos.');
      }

      if (dto.expectedRevision !== undefined && current.revision !== dto.expectedRevision) {
        throw new ConflictException('La comanda cambió. Recárgala antes de cobrar.');
      }
      const productsSubtotal = current.items.reduce((sum, item) => sum.add(item.totalPrice), new Prisma.Decimal(0));
      if (!calculateOrderTotal(productsSubtotal, current.deliveryFee, current).equals(current.subtotal)) {
        throw new ConflictException({ code: 'FINANCIAL_REVIEW_REQUIRED' });
      }
      if (current.orderCheckout && (!current.orderCheckout.total.equals(current.subtotal) ||
        ['FINANCIAL_REVIEW_REQUIRED', 'CANCELLED', 'EXPIRED'].includes(current.orderCheckout.status))) {
        throw new ConflictException({ code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' });
      }

      const session = await tx.cashSession.findFirst({
        where: {
          id: current.cashSessionId,
          status: CashSessionStatus.OPEN,
        },
      });

      if (!session) {
        throw new BadRequestException('La sesión de caja asociada a esta comanda ya no está abierta.');
      }

      this.assertDeliveryCheckoutAllowed(current);

      const canonicalPaymentIntent = current.orderCheckout?.paymentPreference === 'ONLINE'
        ? current.orderCheckout.paymentIntents[0] ?? null
        : null;
      if (current.orderCheckout?.paymentPreference === 'ONLINE') {
        if (
          current.orderCheckout.paymentIntents.length !== 1 ||
          !canonicalPaymentIntent ||
          !canonicalPaymentIntent.amount.equals(current.subtotal) ||
          canonicalPaymentIntent.currency !== 'COP'
        ) {
          throw new ConflictException({ code: 'CANONICAL_PAYMENT_NOT_VERIFIED' });
        }
      }

      const salePayload: CreateSaleDto = {
        baseSubtotal: dto.baseSubtotal,
        channel: this.mapOrderTypeToSaleChannel(current.type),
        tableLabel: current.table?.label ?? undefined,
        deliveryReference: current.deliveryReference ?? undefined,
        customerName: current.customerName ?? undefined,
        customerPhone: current.customerPhone ?? undefined,
        deliveryFee: toNumber(current.deliveryFee ?? 0),
        deliveryFeeSuggested: current.deliveryFeeSuggested != null ? toNumber(current.deliveryFeeSuggested) : undefined,
        deliveryFeeEdited: current.deliveryFeeEdited ?? false,
        deliveryFeeEditReason: current.deliveryFeeEditReason ?? undefined,
        deliveryDistanceKm: current.deliveryDistanceKm != null ? toNumber(current.deliveryDistanceKm) : undefined,
        deliveryZoneLabel: current.deliveryZoneLabel ?? undefined,
        deliveryPricingBreakdown: current.deliveryPricingBreakdown ?? undefined,
        deliveryCalculationVersion: current.deliveryCalculationVersion ?? undefined,
        notes: dto.notes?.trim() || current.notes || undefined,
        items: current.items.map((item) => ({
          productId: item.productId,
          quantity: toNumber(item.quantity),
          unitPrice: toNumber(item.unitPrice),
          notes: item.notes ?? undefined,
        })),
        payments: dto.payments,
      };

      const sale = await this.salesService.createInTransaction(tx, salePayload, actorId, session.id, {
        orderTicketId: current.id,
        paymentIntentId: canonicalPaymentIntent?.id,
        orderAdjustment: { manualCharge: current.manualCharge, discount: current.discount },
        orderItemTotals: current.items.map((item) => item.totalPrice),
      });

      if (current.type === OrderTicketType.DELIVERY) {
        await tx.deliveryPricingAudit.updateMany({
          where: {
            orderTicketId: current.id,
            saleId: null,
          },
          data: {
            saleId: sale.id,
          },
        });
      }

      const updatedOrder = await tx.orderTicket.update({
        where: { id: current.id },
        data: {
          status: OrderTicketStatus.PAID,
          paidAt: new Date(),
          notes: dto.notes?.trim() || current.notes || null,
        },
        include: orderInclude,
      });

      if (current.tableId) {
        await tx.diningTable.update({
          where: { id: current.tableId },
          data: { status: DiningTableStatus.FREE },
        });
      }

      await this.auditService.log(
        {
          userId: actorId,
          action: 'CHECKOUT',
          module: 'orders',
          entity: 'order_ticket',
          entityId: id,
          newValues: {
            payments: dto.payments,
            saleId: sale.id,
          },
        },
        tx,
      );

      if (this.modules) await this.modules.get(WhatsappPaidSaleNotifications,{strict:false}).enqueue(sale.id,actorId,tx);
      return { order: updatedOrder, sale };
    });

    this.realtimeService.publishDeliveryWorkflowUpdated({
      entityId: result.order.id,
      workflowStatus: result.order.deliveryWorkflowStatus ?? DeliveryWorkflowStatus.DELIVERED,
      actorId,
    });
    await this.resolveOperationalAlerts({
      module: 'waiters',
      entityType: 'order_ticket',
      entityId: result.order.id,
      types: ['WAITER_ORDER_CREATED', 'WAITER_ORDER_UPDATED', 'WAITER_ORDER_READY_FOR_PAYMENT', 'WAITER_ORDER_CLAIMED'],
      resolvedById: actorId,
    });
    this.realtimeService.publishOrderUpdated({
      entityId: result.order.id,
      orderType: result.order.type,
      status: result.order.status,
      actorId,
    });
    this.realtimeService.publishOperationalRefresh('all');

    // A73 (CRITICAL, blind red-team finding, live PoC-confirmed): POST /orders/:id/checkout
    // returned BOTH the raw `orderInclude`-shaped order (`items[].product.costPrice`) AND the raw
    // `Sale` created via `SalesService.createInTransaction()` (`items[].product.costPrice` again,
    // via that same unshaped `include: { product: true }`) to any caller holding
    // `orders.checkout` (admin/cashier/supervisor), none of whom besides admin hold
    // `products.update`. `result.order` uses this module's own gate; `result.sale` reuses
    // `SalesService.stripSaleCostForViewer()` (the exact same `canViewCost()`/`stripSaleCost()`
    // gate `SalesService.create()`/`findAll()`/`findOne()` already enforce) rather than
    // reimplementing it here.
    return {
      order: canViewOrderCost(viewerPermissions) ? result.order : this.stripOrderItemsCost(result.order),
      sale: this.salesService.stripSaleCostForViewer(result.sale, viewerPermissions),
    };
  }

  private assertDeliveryCheckoutAllowed(order: {
    type: OrderTicketType;
    deliveryPricingStatus?: string | null;
    deliveryRequiresManualQuote?: boolean | null;
    deliveryFee?: Prisma.Decimal | number | null;
    deliveryPricingBreakdown?: Prisma.JsonValue | null;
    deliveryCalculationVersion?: string | null;
  }) {
    if (order.type !== OrderTicketType.DELIVERY) {
      return;
    }

    const status = order.deliveryPricingStatus;
    const canCheckout = status === 'LOCAL_FREE' || status === 'AUTO_PRICED';
    const fee = order.deliveryFee == null ? null : Number(order.deliveryFee);
    const hasCalculationSnapshot =
      Boolean(order.deliveryCalculationVersion?.trim()) &&
      order.deliveryPricingBreakdown != null;

    if (
      !canCheckout ||
      !hasCalculationSnapshot ||
      order.deliveryRequiresManualQuote ||
      fee == null ||
      !Number.isFinite(fee)
    ) {
      throw new BadRequestException('El domicilio requiere una tarifa automática válida antes de cobrar.');
    }
  }

  async reopen(id: string, dto: ReopenOrderTicketDto, actorId: string, viewerPermissions?: string[]) {
    const reason = requireRecoveryReason(dto.reason);

    const current = await this.prisma.orderTicket.findUnique({
      where: { id },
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
            payments: {
              include: {
                paymentMethod: true,
              },
            },
          },
        },
      },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la comanda.');
    }

    if (current.status !== OrderTicketStatus.PAID) {
      throw new BadRequestException('Solo una comanda ya cobrada se puede reabrir.');
    }

    if (!current.sale || current.sale.status !== SaleStatus.PAID) {
      throw new BadRequestException('La comanda no tiene una venta pagada activa para revertir.');
    }

    const currentSale = current.sale!;

    const result = await this.prisma.$transaction(async (tx) => {
      // Revalidate after acquiring the row lock so concurrent reopen requests cannot
      // both apply cash and stock reversals from the same paid order.
      await tx.$queryRaw`
        SELECT id
        FROM order_tickets
        WHERE id = ${id}
        FOR UPDATE
      `;
      const lockedOrder = await tx.orderTicket.findUnique({
        where: { id },
        select: {
          ...recoveryFinancialEvidenceSelect,
          status: true,
          sale: {
            select: { id: true, status: true },
          },
        },
      });
      if (!lockedOrder || lockedOrder.status !== OrderTicketStatus.PAID) {
        throw new BadRequestException('Solo una comanda ya cobrada se puede reabrir.');
      }
      assertRecoveryFinancialEvidence(lockedOrder);
      if (!lockedOrder.sale || lockedOrder.sale.status !== SaleStatus.PAID) {
        throw new BadRequestException('La comanda no tiene una venta pagada activa para revertir.');
      }
      if (lockedOrder.sale.id !== currentSale.id) {
        throw new ConflictException('La venta vinculada cambió. Recarga la comanda antes de reabrir.');
      }
      await assertRecoverySaleCycle(tx, id, lockedOrder.sale.id, dto.expectedSaleId);

      const session = await tx.cashSession.findFirst({
        where: {
          id: current.cashSessionId,
          status: CashSessionStatus.OPEN,
        },
      });

      if (!session) {
        throw new BadRequestException('La caja asociada a esta comanda ya no está abierta.');
      }

      await requireOpenCashSession(tx, current.cashSessionId);

      if (current.type === OrderTicketType.DINE_IN && current.tableId) {
        await this.resolveTableForOrder(tx, current.tableId, current.type, current.id);
      }

      await this.restoreSaleStockForReopen(tx, currentSale.items, actorId, currentSale.id);

      await Promise.all(
        currentSale.payments.map((payment) =>
          tx.cashMovement.create({
            data: {
              cashSessionId: current.cashSessionId,
              type: CashMovementType.ADJUSTMENT,
              amount: payment.amount.neg(),
              paymentMethodId: payment.paymentMethodId,
              description: `Reversa por reapertura de ${current.number}`,
              referenceType: 'order_reopen',
              referenceId: current.id,
              classification: 'Reapertura de comanda',
              createdById: actorId,
            },
          }),
        ),
      );

      await tx.sale.update({
        where: { id: currentSale.id },
        data: {
          status: SaleStatus.CANCELLED,
          orderTicketId: null,
          notes: [currentSale.notes, `Reapertura de comanda: ${reason}`].filter(Boolean).join('\n'),
        },
      });

      const reopenedOrder = await tx.orderTicket.update({
        where: { id: current.id },
        data: {
          status: OrderTicketStatus.OPEN,
          paidAt: null,
          cancelledAt: null,
          notes: [current.notes, `Reabierta: ${reason}`].filter(Boolean).join('\n'),
          revision: {
            increment: 1,
          },
        },
        include: orderInclude,
      });

      if (current.tableId) {
        await tx.diningTable.update({
          where: { id: current.tableId },
          data: { status: DiningTableStatus.OCCUPIED },
        });
      }

      await this.auditService.log(
        {
          userId: actorId,
          action: 'REOPEN',
          module: 'orders',
          entity: 'order_ticket',
          entityId: id,
          oldValues: {
            status: current.status,
            saleId: currentSale.id,
            saleNumber: currentSale.number,
          },
          newValues: {
            status: reopenedOrder.status,
            reason,
          },
        },
        tx,
      );

      return reopenedOrder;
    });

    this.realtimeService.publishOrderUpdated({
      entityId: result.id,
      orderType: result.type,
      status: result.status,
      actorId,
    });
    this.realtimeService.publishOperationalRefresh('all');

    // A73 (CRITICAL, blind red-team finding): POST /orders/:id/reopen returned the raw
    // `orderInclude`-shaped order — including `items[].product.costPrice` — to any caller holding
    // `orders.update` (admin/cashier/supervisor), none of whom besides admin hold
    // `products.update`. Same gate as findAll()/findOne() (A69/A70).
    return {
      success: true,
      orderTicket: canViewOrderCost(viewerPermissions) ? result : this.stripOrderItemsCost(result),
    };
  }

  private async getCurrentCashSession() {
    const session = await this.prisma.cashSession.findFirst({
      where: { status: CashSessionStatus.OPEN },
      orderBy: { openedAt: 'desc' },
    });

    if (!session) {
      throw new BadRequestException('Debes tener una caja abierta antes de gestionar comandas.');
    }

    return session;
  }

  private async resolveTableForOrder(
    tx: Prisma.TransactionClient,
    tableId: string | null | undefined,
    type: OrderTicketType,
    currentOrderId?: string,
  ) {
    if (type === OrderTicketType.DELIVERY && !tableId) {
      return null;
    }

    if (type !== OrderTicketType.DINE_IN) {
      if (tableId) {
        throw new BadRequestException('Solo las comandas en mesa se pueden asignar a una mesa.');
      }

      return null;
    }

    if (!tableId) {
      throw new BadRequestException('Las comandas en mesa requieren una mesa asignada.');
    }

    await tx.$queryRawUnsafe('SELECT id FROM dining_tables WHERE id = $1 FOR UPDATE', tableId);
    const table = await tx.diningTable.findUnique({
      where: { id: tableId },
      include: {
        orderTickets: {
          where: {
            status: {
              in: ACTIVE_ORDER_STATUSES,
            },
            ...(currentOrderId
              ? {
                  id: {
                    not: currentOrderId,
                  },
                }
              : {}),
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

    if (table.status === DiningTableStatus.RESERVED) {
      const current = currentOrderId
        ? await tx.orderTicket.findUnique({ where: { id: currentOrderId }, select: { tableId: true } })
        : null;
      if (current?.tableId !== table.id) {
        throw new ConflictException({ code: 'TABLE_RESERVED', message: 'La mesa está reservada. Libera la reserva antes de abrir o trasladar una comanda.' });
      }
    }

    if (table.orderTickets.length) {
      throw new BadRequestException('La mesa seleccionada ya tiene una comanda activa.');
    }

    return table;
  }

  /**
   * SOFIA Round 5 / A55 CLOSURE (CRITICAL, A54 blind red-team finding) — `item.unitPrice` is a
   * CLIENT-SUPPLIED number that must NEVER be trusted as the actual charged price unless the
   * acting operator independently holds price-setting authority. Before this fix, every caller
   * (`create`, `replaceItems`, `syncWaiterOrder` — all reachable by the `waiter` role, which
   * deliberately holds no `orders.checkout`/`cash.*`/discount permission) trusted
   * `item.unitPrice ?? product.salePrice` verbatim, letting `waiter` set any item's persisted,
   * later-checked-out price to anything (down to 0).
   *
   * Investigation confirmed a LEGITIMATE existing use of client-supplied `unitPrice`: the POS
   * screen (`apps/web/src/app/(app)/pos/page.tsx`, `updateItemPrice`) lets a privileged operator
   * (admin/cashier/supervisor — never waiter) manually override an item's price before
   * create/replaceItems, using the SAME shared DTO field. Removing the field entirely would have
   * broken that real feature, so the fix instead gates trust behind
   * `isPrivilegedOrderOperator(actor)` — the SAME admin/cashier/supervisor-vs-waiter boundary
   * this file already uses elsewhere (see `assertWaiterCanOperateTable` call sites) — and reuses
   * the existing generic `AuditService`/`AuditLog` (no new column, no migration) to record any
   * actual override (who/when/product/catalog price/overridden price), mirroring the
   * `deliveryFeeEdited`/`deliveryFeeEditReason` audit pattern used for delivery-fee overrides.
   *
   * `trustProvidedUnitPrice`:
   *  - `false` (waiter, or any non-privileged role): client `item.unitPrice` is ignored;
   *    keep an existing server-approved snapshot, or use the catalog for a new product.
   *  - `true` (admin/cashier/supervisor via `create`/`replaceItems`/`syncWaiterOrder`, OR the
   *    internal `createFromCanonicalCheckout` call whose `itemSnapshots` are already
   *    server-derived from `product.persistedPrice` by SOFIA's commercial authority, never raw
   *    client input): `item.unitPrice` is honored when present, exactly as before.
   */
  private async buildOrderItems(
    tx: Prisma.TransactionClient,
    items: Array<{
      productId: string;
      quantity: number;
      unitPrice?: number;
      notes?: string;
      modifiersSnapshot?: Prisma.InputJsonValue;
    }>,
    options: {
      trustProvidedUnitPrice: boolean;
      existingItems?: Array<{
        productId: string;
        quantity: Prisma.Decimal;
        unitPrice: Prisma.Decimal;
        totalPrice: Prisma.Decimal;
        notes: string | null;
        modifiersSnapshot?: Prisma.JsonValue;
      }>;
    },
  ) {
    const result: Array<{
      productId: string;
      quantity: Prisma.Decimal;
      unitPrice: Prisma.Decimal;
      totalPrice: Prisma.Decimal;
      notes?: string;
      modifiersSnapshot?: Prisma.InputJsonValue;
    }> = [];
    const priceOverrides: Array<{
      productId: string;
      productName: string;
      catalogUnitPrice: number;
      overriddenUnitPrice: number;
    }> = [];

    for (const item of items) {
      // BLOQUEO CONCURRENCIA: Bloquear producto antes de validar stock
      await tx.$queryRawUnsafe(`SELECT id FROM products WHERE id = $1 FOR UPDATE`, item.productId);

      const product = await tx.product.findUnique({
        where: { id: item.productId },
      });

      if (!product || !product.isActive) {
        throw new BadRequestException('Uno de los productos no está disponible.');
      }

      const quantity = toDecimal(item.quantity);
      const catalogUnitPrice = toDecimal(product.salePrice);
      const providedUnitPrice =
        options.trustProvidedUnitPrice && item.unitPrice !== undefined && item.unitPrice !== null
          ? toDecimal(item.unitPrice)
          : null;
      const candidates = options.existingItems?.filter((existing) => existing.productId === item.productId) ?? [];
      const matching = candidates.filter((existing) => (existing.notes ?? '').trim() === (item.notes ?? '').trim());
      if (new Set(matching.map(kitchenPreparationKey)).size > 1) {
        throw new ConflictException({ code: 'KITCHEN_PREPARATION_VARIANT_REQUIRES_REVIEW' });
      }
      let persisted = matching.length === 1 ? matching[0] : candidates.length === 1 ? candidates[0] : undefined;
      if (matching.length > 1 && matching.every(line => line.unitPrice.equals(matching[0]!.unitPrice))) {
        persisted = { ...matching[0]!,
          quantity: matching.reduce((sum, line) => sum.add(line.quantity), new Prisma.Decimal(0)),
          totalPrice: matching.reduce((sum, line) => sum.add(line.totalPrice), new Prisma.Decimal(0)),
        };
      }
      if (!options.trustProvidedUnitPrice && candidates.length > 1 && !persisted) {
        throw new ConflictException({ code: 'FINANCIAL_REVIEW_REQUIRED' });
      }
      const unitPrice = providedUnitPrice ?? persisted?.unitPrice ?? catalogUnitPrice;
      assertMoney(unitPrice);
      if (!quantity.isFinite() || !quantity.greaterThan(0) || quantity.decimalPlaces() > 3) {
        throw new BadRequestException('La cantidad debe ser positiva y tener como máximo tres decimales.');
      }
      const totalPrice = persisted && quantity.equals(persisted.quantity) && unitPrice.equals(persisted.unitPrice)
        ? persisted.totalPrice : quantity.mul(unitPrice).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

      if (providedUnitPrice && !providedUnitPrice.equals(catalogUnitPrice)) {
        priceOverrides.push({
          productId: product.id,
          productName: product.name,
          catalogUnitPrice: toNumber(catalogUnitPrice),
          overriddenUnitPrice: toNumber(providedUnitPrice),
        });
      }

      if (
        product.kind === ProductKind.DIRECT_STOCK &&
        product.trackStock &&
        product.currentStock.lessThan(quantity)
      ) {
        throw new BadRequestException(`Stock insuficiente para ${product.name}.`);
      }

      result.push({
        productId: product.id,
        quantity,
        unitPrice,
        totalPrice,
        notes: item.notes === undefined ? persisted?.notes ?? undefined : item.notes,
        modifiersSnapshot: item.modifiersSnapshot ?? (persisted?.modifiersSnapshot ?? matching[0]?.modifiersSnapshot) as Prisma.InputJsonValue | undefined,
      });
    }

    return { items: result, priceOverrides };
  }

  /**
   * SOFIA Round 5 / A55 CLOSURE: writes one `AuditLog` row per manual item-price override so a
   * privileged operator's (admin/cashier/supervisor) decision to charge something other than
   * `product.salePrice` is never silent, mirroring the `deliveryFeeEdited`/`deliveryFeeEditReason`
   * audit pattern used for delivery-fee overrides. No-op when there are no overrides.
   */
  private async auditItemPriceOverrides(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    orderId: string,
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
          userId: actor.sub,
          actorRole: actor.roles.join(','),
          action: 'ORDER_ITEM_PRICE_OVERRIDDEN',
          module: 'orders',
          entity: 'order_ticket_item',
          entityId: orderId,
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

  private parseCanonicalCheckoutItems(value: Prisma.JsonValue) {
    if (!Array.isArray(value) || !value.length) {
      throw new BadRequestException('El checkout no contiene productos válidos.');
    }
    return value.map((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new BadRequestException('El checkout contiene un producto inválido.');
      }
      const item = raw as Record<string, unknown>;
      const productId = typeof item.productId === 'string' ? item.productId : '';
      const quantity = Number(item.quantity);
      const unitPrice = Number(item.unitPrice);
      if (!productId || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new BadRequestException('El checkout contiene cantidades o precios inválidos.');
      }
      const modifiers = Array.isArray(item.modifiers) ? item.modifiers : [];
      return {
        productId,
        quantity,
        unitPrice,
        notes: typeof item.notes === 'string' ? item.notes.slice(0, 240) : undefined,
        modifiersSnapshot: modifiers as Prisma.InputJsonValue,
      };
    });
  }

  private async applyDeliveryLocationForLogisticsOnlyInTransaction(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      customerPhone: string | null;
      deliveryDestinationRevision: number;
      deliveryLogisticsLatitude: Prisma.Decimal | null;
      deliveryLogisticsLongitude: Prisma.Decimal | null;
      deliveryFee: Prisma.Decimal;
      subtotal: Prisma.Decimal;
    },
    observation: { latitude: Prisma.Decimal; longitude: Prisma.Decimal; receivedAt: Date },
    actorId?: string,
  ) {
    const updatedOrder = await tx.orderTicket.update({
      where: { id: order.id },
      data: {
        deliveryLogisticsLatitude: observation.latitude,
        deliveryLogisticsLongitude: observation.longitude,
        deliveryLogisticsReceivedAt: observation.receivedAt,
        deliveryStatusUpdatedAt: new Date(),
        revision: { increment: 1 },
      },
      include: orderInclude,
    });

    await this.auditService.log(
      {
        userId: actorId || undefined,
        action: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY',
        module: 'orders',
        entity: 'order_ticket',
        entityId: updatedOrder.id,
        oldValues: {
          locationPresent: order.deliveryLogisticsLatitude != null && order.deliveryLogisticsLongitude != null,
          subtotal: order.subtotal,
          deliveryFee: order.deliveryFee,
        },
        newValues: {
          phoneMasked: this.maskPhoneForAudit(order.customerPhone),
          latitude: observation.latitude,
          longitude: observation.longitude,
          destinationRevision: order.deliveryDestinationRevision,
          locationPresent: true,
          source: 'whatsapp_location',
          pricingPreserved: true,
          feeChanged: false,
          totalChanged: false,
          locationSavedForDelivery: true,
          subtotal: updatedOrder.subtotal,
          deliveryFee: updatedOrder.deliveryFee,
        },
      },
      tx,
    );

    return updatedOrder;
  }

  async captureDeliveryLocationFromWhatsapp(input: {
    sourceEventKey?: string | null;
    payloadHash?: string | null;
    rawSenderJid?: string | null;
    participantJid?: string | null;
    remoteJid?: string | null;
    senderPhoneCandidates: string[];
    latitude: number;
    longitude: number;
    rawPayload?: Prisma.InputJsonValue | null;
    actorId?: string | null;
  }) {
    if (!isValidDeliveryPoint(input.latitude, input.longitude)) {
      throw new BadRequestException('La ubicación debe contener una pareja válida de coordenadas.');
    }
    const normalizedCandidates = Array.from(
      new Set(input.senderPhoneCandidates.map((phone) => this.normalizeDeliveryPhone(phone)).filter(Boolean)),
    );

    let inbox;
    try {
      inbox = await this.prisma.deliveryLocationInbox.create({
        data: {
          sourceEventKey: input.sourceEventKey ?? null,
          payloadHash: input.payloadHash ?? null,
          rawSenderJid: this.maskWhatsappIdentifier(input.rawSenderJid),
          participantJid: this.maskWhatsappIdentifier(input.participantJid),
          remoteJid: this.maskWhatsappIdentifier(input.remoteJid),
          normalizedSenderPhone: this.maskPhoneForAudit(normalizedCandidates[0]),
          latitude: toDecimal(input.latitude),
          longitude: toDecimal(input.longitude),
          rawPayload: input.rawPayload ?? undefined,
        },
      });
    } catch (error) {
      if (!input.sourceEventKey || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
        throw error;
      }
      const replay = await this.prisma.deliveryLocationInbox.findUniqueOrThrow({
        where: { sourceEventKey: input.sourceEventKey },
        include: { matchedOrder: { include: orderInclude } },
      });
      if (replay.payloadHash && input.payloadHash && replay.payloadHash !== input.payloadHash) {
        throw new ConflictException('La identidad del evento de ubicación no coincide con su contenido.');
      }
      if (replay.processedAt) {
        const alert = await this.prisma.operationalAlert.findFirst({
          where: { deliveryLocationInboxId: replay.id },
          orderBy: { createdAt: 'desc' },
        });
        return {
          inbox: replay,
          order: replay.matchStatus === DeliveryLocationInboxStatus.APPLIED ? replay.matchedOrder : null,
          alert,
          matchedRule: replay.matchedRule,
        };
      }
      inbox = replay;
    }

    const activeDeliveryOrders = await this.prisma.orderTicket.findMany({
      where: {
        type: OrderTicketType.DELIVERY,
        status: {
          in: ACTIVE_ORDER_STATUSES,
        },
      },
      select: {
        id: true,
        type: true,
        status: true,
        customerPhone: true,
        deliveryCustomerId: true,
        deliveryDestinationRevision: true,
      },
      orderBy: { openedAt: 'desc' },
    });

    const matched = this.resolveDeliveryLocationMatch(activeDeliveryOrders, normalizedCandidates);

    if (matched.status === 'REQUIRES_REVIEW') {
      const { unresolved, order, alert, replayed } = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtextextended(${`delivery-location:${inbox.id}`}, 0))
        `;
        const currentInbox = await tx.deliveryLocationInbox.findUniqueOrThrow({
          where: { id: inbox.id },
          include: { matchedOrder: { include: orderInclude } },
        });
        if (currentInbox.processedAt) {
          const alert = await tx.operationalAlert.findFirst({
            where: { deliveryLocationInboxId: currentInbox.id },
            orderBy: { createdAt: 'desc' },
          });
          return {
            unresolved: currentInbox,
            order: currentInbox.matchStatus === DeliveryLocationInboxStatus.APPLIED ? currentInbox.matchedOrder : null,
            alert,
            replayed: true,
          };
        }
        const unresolved = await tx.deliveryLocationInbox.update({
          where: { id: currentInbox.id, version: currentInbox.version },
          data: {
            version: { increment: 1 },
            matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW,
            reviewReason: matched.reason,
            processingNotes: 'No fue posible correlacionar automáticamente la ubicación con una comanda activa.',
            processedAt: new Date(),
          },
        });
        let alert = await tx.operationalAlert.findFirst({
          where: {
            type: 'DELIVERY_LOCATION_PENDING_REVIEW',
            deliveryLocationInboxId: unresolved.id,
          },
        });
        if (!alert) {
          alert = await tx.operationalAlert.create({
            data: {
              type: 'DELIVERY_LOCATION_PENDING_REVIEW',
              module: 'deliveries',
              severity: OperationalAlertSeverity.WARNING,
              title: 'Ubicación pendiente de vincular',
              message: 'Llegó una ubicación de WhatsApp, pero el sistema no pudo determinar automáticamente a qué domicilio pertenece.',
              entityType: 'delivery_location_inbox',
              entityId: unresolved.id,
              actorId: input.actorId ?? null,
              deliveryLocationInboxId: unresolved.id,
              metadata: {
                reviewReason: matched.reason,
                senderIdentitiesMasked: normalizedCandidates
                  .map((candidate) => this.maskPhoneForAudit(candidate))
                  .filter(Boolean),
                valuesSanitized: true,
              },
            },
          });
        }
        return { unresolved, order: null, alert, replayed: false };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

      if (replayed) return { inbox: unresolved, order, alert, matchedRule: unresolved.matchedRule };
      if (alert) this.publishOperationalAlert(alert);

      this.realtimeService.publishDeliveryLocationPending({
        inboxId: unresolved.id,
        reason: 'manual_review_required',
        actorId: input.actorId ?? null,
      });
      this.realtimeService.publishOperationalRefresh('all');

      return {
        inbox: unresolved,
        order: null,
        alert,
        matchedRule: null,
      };
    }

    const applied = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`delivery-location:${inbox.id}`}, 0))
      `;
      const currentInbox = await tx.deliveryLocationInbox.findUniqueOrThrow({
        where: { id: inbox.id },
        include: { matchedOrder: { include: orderInclude } },
      });
      if (currentInbox.processedAt) {
        const alert = await tx.operationalAlert.findFirst({
          where: { deliveryLocationInboxId: currentInbox.id },
          orderBy: { createdAt: 'desc' },
        });
        return { kind: 'REPLAY' as const, inbox: currentInbox, alert };
      }

      await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${matched.order.id} FOR UPDATE`;
      const order = await tx.orderTicket.findUniqueOrThrow({ where: { id: matched.order.id } });
      const recipientChanged = this.normalizeDeliveryPhone(order.customerPhone) !==
        this.normalizeDeliveryPhone(matched.order.customerPhone);
      const reviewReason = order.type !== OrderTicketType.DELIVERY || !ACTIVE_ORDER_STATUSES.includes(order.status)
        ? 'ORDER_NOT_ACTIVE'
        : recipientChanged ? 'DELIVERY_RECIPIENT_CHANGED'
          : order.deliveryDestinationRevision !== matched.order.deliveryDestinationRevision ? 'DELIVERY_DESTINATION_CHANGED'
            : this.deliveryLocationReviewReason(order, Number(currentInbox.latitude), Number(currentInbox.longitude));
      if (reviewReason) {
        const review = await this.recordDeliveryLocationReview(tx, currentInbox, matched.order, reviewReason, input.actorId);
        return { kind: 'CONFLICT' as const, ...review };
      }

      const updated = await this.applyDeliveryLocationForLogisticsOnlyInTransaction(
        tx, order, currentInbox, input.actorId ?? undefined,
      );
      const appliedInbox = await tx.deliveryLocationInbox.update({
        where: { id: currentInbox.id, version: currentInbox.version },
        data: {
          version: { increment: 1 },
          matchedDestinationRevision: order.deliveryDestinationRevision,
          matchStatus: DeliveryLocationInboxStatus.APPLIED,
          matchedOrderId: updated.id,
          matchedCustomerId: updated.deliveryCustomerId ?? null,
          matchedRule: matched.rule,
          processingNotes: `Ubicación aplicada automáticamente a ${updated.number}.`,
          processedAt: new Date(),
        },
      });
      const infoAlert = await tx.operationalAlert.create({
        data: {
          type: 'DELIVERY_LOCATION_RECEIVED',
          module: 'deliveries',
          severity: OperationalAlertSeverity.INFO,
          title: 'Ubicación en vivo recibida',
          message: `El pedido ${updated.number} recibió ubicación para logística. Tarifa de domicilio conservada.`,
          entityType: 'order_ticket',
          entityId: updated.id,
          actorId: input.actorId ?? null,
          deliveryLocationInboxId: appliedInbox.id,
          metadata: {
            matchedRule: matched.rule,
            event: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY',
            source: 'whatsapp_location',
            pricingPreserved: true,
            feeChanged: false,
            totalChanged: false,
            locationSavedForDelivery: true,
          },
        },
      });
      return { kind: 'APPLIED' as const, updated, appliedInbox, infoAlert };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

    if (applied.kind === 'REPLAY') {
      return {
        inbox: applied.inbox,
        order: applied.inbox.matchStatus === DeliveryLocationInboxStatus.APPLIED ? applied.inbox.matchedOrder : null,
        alert: applied.alert,
        matchedRule: applied.inbox.matchedRule,
      };
    }
    if (applied.kind === 'CONFLICT') {
      this.publishOperationalAlert(applied.alert);
      this.realtimeService.publishDeliveryLocationPending({
        inboxId: applied.inbox.id,
        reason: 'commercial_coordinates_conflict',
        actorId: input.actorId ?? null,
      });
      return { inbox: applied.inbox, order: null, alert: applied.alert, matchedRule: applied.inbox.matchedRule };
    }
    const { updated, appliedInbox, infoAlert } = applied;
    this.publishOperationalAlert(infoAlert);

    this.realtimeService.publishDeliveryLocationReceived({
      entityId: updated.id,
      inboxId: appliedInbox.id,
      actorId: input.actorId ?? null,
    });
    this.realtimeService.publishOperationalRefresh('all');

    return {
      inbox: appliedInbox,
      order: updated,
      alert: infoAlert,
      matchedRule: matched.rule,
    };
  }

  async applyDeliveryLocationFromWhatsapp(phone: string, latitude: number, longitude: number, actorId?: string) {
    const result = await this.captureDeliveryLocationFromWhatsapp({
      senderPhoneCandidates: phone ? [phone] : [],
      latitude,
      longitude,
      actorId: actorId ?? null,
    });

    return result.order;
  }

  async findDeliveryLocationInbox(status?: DeliveryLocationInboxStatus) {
    const items = await this.prisma.deliveryLocationInbox.findMany({
      where: status ? { matchStatus: status } : undefined,
      include: {
        matchedOrder: {
          select: {
            id: true,
            number: true,
            customerName: true,
            customerPhone: true,
            updatedAt: true,
          },
        },
        matchedCustomer: {
          select: {
            id: true,
            fullName: true,
            phone: true,
          },
        },
      },
      orderBy: [{ matchStatus: 'asc' }, { receivedAt: 'desc' }],
      take: 50,
    });

    const activeOrders = await this.prisma.orderTicket.findMany({
      where: {
        type: OrderTicketType.DELIVERY,
        status: {
          in: ACTIVE_ORDER_STATUSES,
        },
      },
      select: {
        id: true,
        number: true,
        customerName: true,
        customerPhone: true,
        updatedAt: true,
      },
      orderBy: { openedAt: 'desc' },
      take: 50,
    });

    return items.map((item) => {
      const normalizedPhone = item.normalizedSenderPhone ? this.normalizeDeliveryPhone(item.normalizedSenderPhone) : '';
      const candidateOrders = activeOrders.filter((order) => {
        const orderPhone = this.normalizeDeliveryPhone(order.customerPhone);
        if (!normalizedPhone) {
          return true;
        }

        return orderPhone === normalizedPhone || orderPhone.endsWith(normalizedPhone.slice(-10));
      });

      return {
        ...item,
        candidateOrders,
      };
    });
  }

  private async recordDeliveryLocationReview(
    tx: Prisma.TransactionClient,
    inbox: { id: string; version: number; matchStatus: DeliveryLocationInboxStatus;
      matchedOrderId: string | null; matchedDestinationRevision: number | null; reviewReason: string | null },
    order: { id: string; deliveryCustomerId?: string | null; deliveryDestinationRevision: number },
    reason: string,
    actorId?: string | null,
  ) {
    const alreadyRecorded = inbox.matchStatus === DeliveryLocationInboxStatus.REQUIRES_REVIEW &&
      inbox.matchedOrderId === order.id && inbox.matchedDestinationRevision === order.deliveryDestinationRevision &&
      inbox.reviewReason === reason;
    const notes = reason === 'COMMERCIAL_COORDINATES_MISMATCH'
      ? 'La ubicación recibida difiere de las coordenadas comerciales confirmadas.'
      : 'La ubicación requiere revisar el destino comercial antes de aplicarla.';
    const review = alreadyRecorded
      ? await tx.deliveryLocationInbox.findUniqueOrThrow({ where: { id: inbox.id } })
      : await tx.deliveryLocationInbox.update({
      where: { id: inbox.id, version: inbox.version },
      data: {
        version: { increment: 1 },
        matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW,
        matchedOrderId: order.id,
        matchedCustomerId: order.deliveryCustomerId ?? null,
        matchedDestinationRevision: order.deliveryDestinationRevision,
        reviewReason: reason,
        matchedRule: 'coordinate_conflict',
        processingNotes: notes,
        processedAt: new Date(),
      },
    });
    const existingAlert = await tx.operationalAlert.findFirst({
      where: { type: 'DELIVERY_LOCATION_PENDING_REVIEW', deliveryLocationInboxId: inbox.id },
    });
    if (alreadyRecorded && existingAlert) return { inbox: review, alert: existingAlert };
    const alertData = {
      title: 'Ubicación de domicilio pendiente de revisión',
      message: notes,
      metadata: {
        matchedOrderId: order.id,
        destinationRevision: order.deliveryDestinationRevision,
        conflict: reason,
        pricingPreserved: true,
        feeChanged: false,
        totalChanged: false,
      },
    };
    const alert = existingAlert
      ? await tx.operationalAlert.update({ where: { id: existingAlert.id }, data: alertData })
      : await tx.operationalAlert.create({
          data: {
            ...alertData,
            type: 'DELIVERY_LOCATION_PENDING_REVIEW',
            module: 'deliveries',
            severity: OperationalAlertSeverity.WARNING,
            entityType: 'delivery_location_inbox',
            entityId: inbox.id,
            actorId: actorId ?? null,
            deliveryLocationInboxId: inbox.id,
          },
        });
    return { inbox: review, alert };
  }

  async resolveDeliveryLocationInbox(
    id: string,
    input: { orderId?: string; ignore?: boolean; notes?: string },
    actor: AuthUser,
  ) {
    if (!input.ignore && !input.orderId) {
      throw new BadRequestException('Selecciona una comanda para aplicar la ubicación pendiente.');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`delivery-location:${id}`}, 0))
      `;
      const inbox = await tx.deliveryLocationInbox.findUnique({ where: { id } });
      if (!inbox) throw new NotFoundException('No se encontró la ubicación pendiente.');

      if (input.ignore) {
        if (inbox.matchStatus === DeliveryLocationInboxStatus.IGNORED) {
          return { kind: 'IGNORED' as const, inbox, resolvedAlerts: [] };
        }
        if (inbox.matchStatus === DeliveryLocationInboxStatus.APPLIED) {
          throw new ConflictException('La ubicación ya fue aplicada y no puede ignorarse.');
        }
        const ignored = await tx.deliveryLocationInbox.update({
          where: { id: inbox.id, version: inbox.version },
          data: {
            version: { increment: 1 },
            matchStatus: DeliveryLocationInboxStatus.IGNORED,
            processingNotes: input.notes?.trim() || 'Marcada como ignorada por operación.',
            processedAt: new Date(),
          },
        });
        const resolvedAlerts = await this.resolveOperationalAlertsInTransaction(tx, {
          module: 'deliveries',
          entityType: 'delivery_location_inbox',
          entityId: ignored.id,
          types: ['DELIVERY_LOCATION_PENDING_REVIEW'],
          resolvedById: actor.sub,
        });
        return { kind: 'IGNORED' as const, inbox: ignored, resolvedAlerts };
      }

      if (inbox.matchStatus === DeliveryLocationInboxStatus.APPLIED) {
        if (inbox.matchedOrderId !== input.orderId) {
          throw new ConflictException('La ubicación ya fue aplicada a otra comanda.');
        }
        const order = await tx.orderTicket.findUniqueOrThrow({
          where: { id: inbox.matchedOrderId },
          include: orderInclude,
        });
        const alert = await tx.operationalAlert.findFirst({
          where: { type: 'DELIVERY_LOCATION_RECEIVED', deliveryLocationInboxId: inbox.id },
        });
        return { kind: 'APPLIED' as const, inbox, order, alert, resolvedAlerts: [] };
      }

      if (inbox.matchStatus === DeliveryLocationInboxStatus.IGNORED) {
        throw new ConflictException('La ubicación ya se marcó como ignorada.');
      }
      if (inbox.matchedOrderId && inbox.matchedOrderId !== input.orderId) {
        throw new ConflictException('La ubicación ya fue correlacionada con otra comanda.');
      }

      await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${input.orderId!} FOR UPDATE`;
      const order = await tx.orderTicket.findUnique({
        where: { id: input.orderId! },
        include: orderInclude,
      });
      if (!order) throw new NotFoundException('No se encontró la comanda seleccionada.');
      this.assertDeliveryOrder(order);

      const previouslyMatched = inbox.matchedOrderId === order.id && inbox.matchedDestinationRevision != null;
      const matchedEvidence = previouslyMatched ? {
        id: order.id,
        deliveryCustomerId: inbox.matchedCustomerId,
        deliveryDestinationRevision: inbox.matchedDestinationRevision!,
      } : order;
      const reviewReason = previouslyMatched && matchedEvidence.deliveryDestinationRevision !== order.deliveryDestinationRevision
        ? 'DELIVERY_DESTINATION_CHANGED'
        : previouslyMatched && matchedEvidence.deliveryCustomerId !== order.deliveryCustomerId
          ? 'DELIVERY_RECIPIENT_CHANGED'
          : this.deliveryLocationReviewReason(order, Number(inbox.latitude), Number(inbox.longitude));
      if (reviewReason) {
        const review = await this.recordDeliveryLocationReview(tx, inbox, matchedEvidence, reviewReason, actor.sub);
        return { kind: 'CONFLICT' as const, ...review, order: null, resolvedAlerts: [] };
      }

      const claimed = await tx.deliveryLocationInbox.updateMany({
        where: {
          id: inbox.id,
          version: inbox.version,
          matchStatus: { in: [DeliveryLocationInboxStatus.PENDING, DeliveryLocationInboxStatus.REQUIRES_REVIEW] },
        },
        data: { version: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new ConflictException('STALE_DELIVERY_LOCATION_INBOX_VERSION');

      const updatedOrder = await this.applyDeliveryLocationForLogisticsOnlyInTransaction(
        tx,
        order,
        inbox,
        actor.sub,
      );
      const resolvedInbox = await tx.deliveryLocationInbox.update({
        where: { id: inbox.id, version: inbox.version + 1 },
        data: {
          matchStatus: DeliveryLocationInboxStatus.APPLIED,
          matchedOrderId: updatedOrder.id,
          matchedCustomerId: updatedOrder.deliveryCustomerId ?? null,
          matchedDestinationRevision: order.deliveryDestinationRevision,
          matchedRule: 'manual_resolution',
          reviewReason: null,
          processingNotes: input.notes?.trim() || `Ubicación aplicada manualmente a ${updatedOrder.number}.`,
          processedAt: new Date(),
        },
      });
      const resolvedAlerts = await this.resolveOperationalAlertsInTransaction(tx, {
        module: 'deliveries',
        entityType: 'delivery_location_inbox',
        entityId: resolvedInbox.id,
        types: ['DELIVERY_LOCATION_PENDING_REVIEW'],
        resolvedById: actor.sub,
      });
      let alert = await tx.operationalAlert.findFirst({
        where: { type: 'DELIVERY_LOCATION_RECEIVED', deliveryLocationInboxId: resolvedInbox.id },
      });
      if (!alert) {
        alert = await tx.operationalAlert.create({
          data: {
            type: 'DELIVERY_LOCATION_RECEIVED',
            module: 'deliveries',
            severity: OperationalAlertSeverity.INFO,
            title: 'Ubicación aplicada manualmente',
            message: `La ubicación pendiente quedó vinculada a ${updatedOrder.number}. Tarifa de domicilio conservada.`,
            entityType: 'order_ticket',
            entityId: updatedOrder.id,
            actorId: actor.sub,
            deliveryLocationInboxId: resolvedInbox.id,
            metadata: {
              event: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY',
              matchedRule: 'manual_resolution',
              source: 'whatsapp_location',
              pricingPreserved: true,
              feeChanged: false,
              totalChanged: false,
              locationSavedForDelivery: true,
            },
          },
        });
      }
      return { kind: 'APPLIED' as const, inbox: resolvedInbox, order: updatedOrder, alert, resolvedAlerts };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

    for (const alert of result.resolvedAlerts) {
      this.publishOperationalAlert({ ...alert, status: OperationalAlertStatus.RESOLVED });
    }
    if (result.kind === 'IGNORED') {
      this.realtimeService.publishOperationalRefresh('all');
      return result.inbox;
    }
    if (result.alert) this.publishOperationalAlert(result.alert);
    if (result.kind === 'CONFLICT') {
      this.realtimeService.publishDeliveryLocationPending({
        inboxId: result.inbox.id,
        reason: 'commercial_coordinates_conflict',
        actorId: actor.sub,
      });
      this.realtimeService.publishOperationalRefresh('all');
      return { inbox: result.inbox, order: null };
    }
    this.realtimeService.publishDeliveryLocationReceived({
      entityId: result.order.id,
      inboxId: result.inbox.id,
      actorId: actor.sub,
    });
    this.realtimeService.publishOrderUpdated({
      entityId: result.order.id,
      orderType: result.order.type,
      status: result.order.status,
      actorId: actor.sub,
    });
    this.realtimeService.publishOperationalRefresh('all');
    // A73 (CRITICAL, blind red-team finding): POST /orders/delivery-location-inbox/:id/resolve
    // returned the raw `orderInclude`-shaped order — including `items[].product.costPrice` — to
    // any caller holding `delivery.update` (admin/cashier/supervisor), none of whom besides admin
    // hold `products.update`. Same gate as findAll()/findOne() (A69/A70).
    return {
      inbox: result.inbox,
      order: canViewOrderCost(actor.permissions) ? result.order : this.stripOrderItemsCost(result.order),
    };
  }

  async listOperationalAlerts(module?: string) {
    // A56/A57: this route must never surface alerts outside its allowlisted modules (see
    // ORDERS_OPERATIONAL_ALERT_MODULES) — in particular never `module: 'sofia'`, which is
    // admin/supervisor-only data owned by the dedicated /admin/sofia/alerts route.
    if (module && !OrdersService.ORDERS_OPERATIONAL_ALERT_MODULES.includes(module)) {
      throw new ForbiddenException('No tiene acceso a alertas operativas de este módulo.');
    }
    return this.prisma.operationalAlert.findMany({
      where: {
        module: module ? module : { in: [...OrdersService.ORDERS_OPERATIONAL_ALERT_MODULES] },
        status: {
          in: [OperationalAlertStatus.OPEN, OperationalAlertStatus.ACKNOWLEDGED],
        },
      },
      orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    });
  }

  async updateOperationalAlert(
    id: string,
    status: 'ACKNOWLEDGED' | 'RESOLVED',
    actor: AuthUser,
    notes?: string,
  ) {
    const current = await this.prisma.operationalAlert.findUnique({
      where: { id },
    });

    if (!current) {
      throw new NotFoundException('No se encontró la alerta operativa.');
    }

    // A56/A57: mirror the read-side module allowlist so this route can never mutate an alert
    // (e.g. silently RESOLVE a SOFIA governance alert) that belongs to a module it is not
    // authorized to touch — closing the same cross-module RBAC gap for writes.
    if (!OrdersService.ORDERS_OPERATIONAL_ALERT_MODULES.includes(current.module)) {
      throw new ForbiddenException('No tiene acceso a alertas operativas de este módulo.');
    }

    const currentMetadata =
      typeof current.metadata === 'object' && current.metadata && !Array.isArray(current.metadata)
        ? (current.metadata as Record<string, unknown>)
        : {};

    const updated = await this.prisma.operationalAlert.update({
      where: { id },
      data: {
        status,
        acknowledgedAt:
          status === OperationalAlertStatus.ACKNOWLEDGED ? current.acknowledgedAt ?? new Date() : current.acknowledgedAt,
        resolvedAt: status === OperationalAlertStatus.RESOLVED ? new Date() : current.resolvedAt,
        resolvedById: status === OperationalAlertStatus.RESOLVED ? actor.sub : current.resolvedById,
        metadata: notes?.trim() ? { ...currentMetadata, resolutionNotes: notes.trim() } : current.metadata ?? undefined,
      },
    });

    this.realtimeService.publishOperationalAlertUpdated({
      alertId: updated.id,
      module: updated.module,
      severity: updated.severity,
      status: updated.status,
      entityType: updated.entityType,
      entityId: updated.entityId,
    });
    this.realtimeService.publishOperationalRefresh('all');

    return updated;
  }

  private mapOrderTypeToSaleChannel(type: OrderTicketType): SaleChannel {
    switch (type) {
      case OrderTicketType.DINE_IN:
        return SaleChannel.MESA;
      case OrderTicketType.TAKEAWAY:
        return SaleChannel.PARA_LLEVAR;
      case OrderTicketType.DELIVERY:
        return SaleChannel.DOMICILIO;
      default:
        return SaleChannel.MOSTRADOR;
    }
  }

  private normalizeDeliveryPhone(phone: string | null | undefined) {
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (!digits) {
      return '';
    }

    if (digits.startsWith('57') && digits.length >= 12) {
      return digits;
    }

    if (digits.length === 10) {
      return `57${digits}`;
    }

    return digits;
  }

  private maskWhatsappIdentifier(identifier?: string | null) {
    if (!identifier) return null;
    const [local, domain] = identifier.split('@', 2);
    const maskedLocal = this.maskPhoneForAudit(local);
    return maskedLocal ? `${maskedLocal}${domain ? `@${domain}` : ''}` : '[REDACTED_IDENTIFIER]';
  }

  private async resolveDeliverySnapshot(
    tx: Prisma.TransactionClient,
    input: {
      orderSubtotal: number;
      expectedDeliveryFee?: number;
      customerName?: string | null;
      customerPhone?: string | null;
      deliveryReference?: string | null;
      latitude?: number | null;
      longitude?: number | null;
      locationSource?: string | null;
      locationProvider?: string | null;
      locationPlaceId?: string | null;
      locationFormattedAddress?: string | null;
      locationConfidence?: 'HIGH' | 'MEDIUM' | 'LOW' | null;
      existing?: {
        deliveryCustomerId?: string | null;
        deliveryDestinationProvenance?: string | null;
        deliveryLatitude?: Prisma.Decimal | number | null;
        deliveryLongitude?: Prisma.Decimal | number | null;
        deliveryLocationSource?: string | null;
        deliveryLocationReceivedAt?: Date | string | null;
        deliveryReference?: string | null;
        deliveryAddressNormalized?: string | null;
        deliveryDistanceKm?: Prisma.Decimal | number | null;
        deliveryZoneLabel?: string | null;
        deliveryFee?: Prisma.Decimal | number | null;
        deliveryFeeSuggested?: Prisma.Decimal | number | null;
        deliveryFeeEdited?: boolean | null;
        deliveryFeeEditReason?: string | null;
        deliveryPricingStatus?: string | null;
        deliveryPricingConfidence?: string | null;
        deliveryPricingBreakdown?: Prisma.JsonValue | null;
        deliveryCalculationVersion?: string | null;
        deliveryRequiresManualQuote?: boolean | null;
        deliveryRouteProvider?: string | null;
        deliveryWeatherProvider?: string | null;
        deliveryGeocodingProvider?: string | null;
        deliveryEstimatedMinutes?: Prisma.Decimal | number | null;
      } | null;
    },
  ) {
    const normalizedPhone = this.normalizeDeliveryPhone(input.customerPhone);
    if (!normalizedPhone) {
      throw new BadRequestException('Los domicilios necesitan un número de teléfono válido.');
    }

    const rawReference = input.deliveryReference?.trim() || null;
    // normalizeAddrForCustomer (customer-normalization.ts) collapses whitespace BEFORE stripping
    // "#", so a single pass over "Carrera 10 # 20-30" leaves a double space where "# " was
    // removed ("carrera 10  20-30") — it is not idempotent. `existingAddress` below reads back an
    // ALREADY-normalized value and normalizes it again (a second pass, which happens to fully
    // collapse that double space), while `normalizedAddress` only gets ONE pass over fresh raw
    // text. Comparing a once-normalized value against a twice-normalized one made every address
    // containing "#" (the canonical Colombian format) spuriously register as a SPATIAL change —
    // defeating RULE 3 for the most common real address shape. Apply the SAME normalizer twice on
    // both sides so the comparison is pass-count-independent; this is a local, minimal
    // counter-measure for a pre-existing non-idempotency bug in the shared normalizer, not a fix
    // to that normalizer itself (out of scope here — see delivery report).
    const normalizedAddress = rawReference ? normalizeAddrForCustomer(normalizeAddrForCustomer(rawReference)) : null;
    const existingAddress = input.existing?.deliveryAddressNormalized
      ? normalizeAddrForCustomer(normalizeAddrForCustomer(input.existing.deliveryAddressNormalized))
      : null;
    const referenceTextChanged =
      normalizedAddress != null &&
      existingAddress != null &&
      normalizedAddress !== existingAddress;
    // RULE 3 fix (fix/delivery-destination-toctou-reintegration-20261006): a trivial,
    // non-spatial text edit (e.g. "casa azul" -> "porton negro" at the SAME address) used to
    // discard real, previously-trusted GPS coordinates just because the raw text differed.
    // That throws away good evidence and can reopen a stale textual zone-alias match at a
    // different tariff. Classify the TEXT CHANGE itself before deciding to discard: only a
    // SPATIAL change — or one we cannot prove is non-spatial (AMBIGUOUS, fail-closed) — may
    // invalidate the existing coordinates. See
    // apps/api/src/delivery/destination-state/spatial-change-classifier.ts.
    const referenceChangeClassification = referenceTextChanged
      ? classifyReferenceTextChange(existingAddress as string, normalizedAddress as string)
      : null;
    const referenceChanged =
      referenceTextChanged && referenceChangeClassification?.classification !== 'NON_SPATIAL';

    const explicitLatitude = input.latitude ?? null;
    const explicitLongitude = input.longitude ?? null;
    const canReuseAnchor = !referenceChanged &&
      SPATIAL_DESTINATION_PROVENANCE.includes(input.existing?.deliveryDestinationProvenance ?? '');
    const existingLatitude =
      canReuseAnchor && input.existing?.deliveryLatitude != null
        ? Number(input.existing.deliveryLatitude)
        : null;
    const existingLongitude =
      canReuseAnchor && input.existing?.deliveryLongitude != null
        ? Number(input.existing.deliveryLongitude)
        : null;

    // RULE 1 fix (fix/delivery-destination-rule1-rule2-reintegration-20261007): the previous
    // `explicitLatitude ?? existingLatitude` / `explicitLongitude ?? existingLongitude` resolved
    // each axis INDEPENDENTLY. Both DTO fields are `@IsOptional()` with no cross-field validator
    // (see update-order-ticket.dto.ts / create-order-ticket.dto.ts), so a turn that submits only a
    // new latitude silently combined it with a stale longitude from a different capture event — a
    // synthetic point never actually proven as a pair, then trusted for pricing/coverage. See
    // apps/api/src/delivery/destination-state/destination-coordinate-pair.ts.
    const coordinateResolution = resolveAtomicCoordinatePair({
      explicitLatitude,
      explicitLongitude,
      existingLatitude,
      existingLongitude,
    });
    const submittedLatitude = coordinateResolution.latitude;
    const submittedLongitude = coordinateResolution.longitude;
    const explicitPair = coordinateResolution.source === 'EXPLICIT_PAIR';
    // RULE 1 fail-closed path: the partial axis is never silently combined with the other axis's
    // existing value. Surfaced on the returned snapshot (`coordinatePairDiscarded`/
    // `coordinatePairDiscardedAxis`) so both call sites (`create`/`update`) can write an audit
    // entry instead of this happening invisibly.
    const pricing = await this.deliveryPricingService.estimate({
      orderSubtotal: input.orderSubtotal,
      addressText: rawReference,
      reference: rawReference,
      latitude: submittedLatitude,
      longitude: submittedLongitude,
      location:
        submittedLatitude != null && submittedLongitude != null
          ? {
              provider: explicitPair ? input.locationProvider ?? input.locationSource ?? null : null,
              placeId: input.locationPlaceId ?? null,
              formattedAddress: input.locationFormattedAddress ?? rawReference,
              latitude: submittedLatitude,
              longitude: submittedLongitude,
              confidence: input.locationConfidence ?? 'HIGH',
            }
          : null,
    }, true);
    const geocoded = pricing.geocodedDestination;
    const hasGeocodedPair = geocoded?.latitude != null && geocoded.longitude != null;
    const latitude = hasGeocodedPair ? geocoded.latitude : submittedLatitude;
    const longitude = hasGeocodedPair ? geocoded.longitude : submittedLongitude;
    assertExpectedDeliveryFee(input.expectedDeliveryFee, pricing.finalFee);
    // RULE 1/2 fix (fix/delivery-destination-rule1-rule2-reintegration-20261007): RULE 3 above
    // correctly discards stale coordinates when the reference-text change is classified
    // SPATIAL/AMBIGUOUS. But if THIS SAME turn supplies no genuinely new EXPLICIT_PAIR, the
    // `pricing` call just above ran with latitude=null/longitude=null. If the new reference text
    // ALSO happens to satisfy the bare textual zone-alias vocabulary ("condados"/"alborada" — see
    // local-zone-match.ts), `DeliveryExternalDataService.resolveDeliveryContext` short-circuits to
    // LOCAL_FREE BEFORE ever attempting geocoding or checking any coordinate — i.e. with ZERO
    // independent spatial re-verification. For an order whose PREVIOUS snapshot already proved a
    // real, non-free pricing status (e.g. OUT_OF_COVERAGE at 42km), this lets the reference text
    // alone "walk" a proven-far order to LOCAL_FREE/fee=0/canCheckout=true — reopening exactly the
    // "textual zone alias overrides trusted spatial data" fraud the TRUSTED_SPATIAL_DATA >
    // TEXTUAL_ZONE_ALIAS architecture exists to prevent (see
    // orders.reference-change-coordinate-discard.redteam.spec.ts for the PoC).
    //
    // Independent review (2026-10-07) found and this revision closes three bypasses of the first
    // version of this guard, all confirmed by executing against the real merged code:
    //
    //   BYPASS 1 (single-axis send): the first version gated on
    //   `explicitLatitude == null && explicitLongitude == null` — the RAW per-axis input. RULE 1's
    //   `resolveAtomicCoordinatePair` discards a PARTIAL single-axis submission (never combines it
    //   with a stale other axis) and resolves to `source: 'NONE'`, but a lone
    //   `explicitLatitude` with no `explicitLongitude` makes `explicitLatitude == null` FALSE, so
    //   the guard never evaluated even though the pricing call above ran with the SAME
    //   latitude=null/longitude=null as the undefended case. Fixed: gate on
    //   `coordinateResolution.source !== 'EXPLICIT_PAIR'` — RULE 1's own verdict on whether a
    //   genuinely new, atomic, trustworthy pair arrived this turn — instead of re-deriving that
    //   signal (incorrectly) from the raw per-axis inputs ourselves.
    //
    //   BYPASS 2 (not sticky across an innocuous resave): the first version additionally required
    //   `referenceChanged === true` THIS turn. Once downgraded to `NEEDS_ADDRESS_CORRECTION`, the
    //   persisted snapshot's coordinates are null and its reference text is the (unchanged) alias
    //   text. A later save that does not alter `deliveryReference` again (a routine POS re-save
    //   while the order is still being built, or a client simply echoing the existing reference)
    //   makes `referenceChanged === false` THIS turn, so the guard never re-evaluated even though
    //   the SAME latitude=null/longitude=null + alias-text LOCAL_FREE recurrence happens every
    //   time. Fixed: dropped the `referenceChanged` condition entirely. It is not needed for
    //   correctness — `priorNonFreeEvidence` already re-derives fresh from
    //   `input.existing.deliveryPricingStatus` every call (which itself becomes
    //   `NEEDS_ADDRESS_CORRECTION`, still `!== 'LOCAL_FREE'`, once this guard has fired once), so
    //   the combination of "no EXPLICIT_PAIR this turn" + "prior evidence says not free" + "the raw
    //   engine result for THIS turn is LOCAL_FREE without geocoding" is sufficient on its own and
    //   is now re-checked on EVERY call, making the block sticky without any extra state. Verified
    //   this does not affect the legitimate carry-forward case: when the reference text is
    //   unchanged and real trusted coordinates survive (RULE 3 did not discard them), the pricing
    //   call above runs with the REAL coordinates, so `pricing.pricingStatus` reflects the real
    //   distance (e.g. `OUT_OF_COVERAGE`), never `LOCAL_FREE` — the extra
    //   `pricing.pricingStatus === 'LOCAL_FREE'` condition below means dropping `referenceChanged`
    //   cannot false-positive-block that case.
    //
    //   BYPASS 3 (`deliveryPricingStatus: null` fails open): `Boolean(X && X !== 'LOCAL_FREE')`
    //   treats a `null`/`undefined` previous status as "no prior evidence" — but a legacy row can
    //   have real previous `deliveryLatitude`/`deliveryLongitude`/`deliveryDistanceKm` with a
    //   `deliveryPricingStatus` left `null` (the column is nullable with no backfill). Fixed:
    //   fail-closed — a `null` status with any real previous spatial evidence (coordinates or a
    //   known distance) is now ALSO treated as "not proven free," exactly like an explicit
    //   non-LOCAL_FREE status.
    //
    // Scope is intentionally narrow: it does not touch the (separate, pre-existing, out-of-scope)
    // fact that `DeliveryPricingEngine.quote()`/`delivery-external-data.service.ts` checked the
    // textual zone alias before any coordinate at all even on a brand-new, never-edited `create()`
    // — see the dedicated, narrower fix for that path (Hallazgo 4) in
    // `delivery-external-data.service.ts`/`delivery-pricing.engine.ts`, scoped to only override the
    // alias when real coordinates independently PROVE out-of-coverage, to avoid charging every
    // legitimate GPS-sharing free-zone customer a new fee (no geofence for the free zone exists in
    // this codebase; see the commit message and delivery report for the full risk analysis of why
    // the broader "coordinates always dictate the tier" version was not applied).
    //
    // H-1 fix (independent review, follow-up to e9d22da): `Boolean(X && X !== 'LOCAL_FREE')`
    // treated ANY non-LOCAL_FREE status as "proven not free" — but `NEEDS_ADDRESS_CORRECTION` and
    // `PROVIDER_UNAVAILABLE` are "we don't know yet" statuses (no address yet, provider down),
    // NOT "proven far." Combined with dropping `referenceChanged` (BYPASS 2's fix), this became a
    // PERMANENT, self-sustaining false positive: any order whose first save didn't resolve to
    // LOCAL_FREE/AUTO_PRICED (no address yet, or `DELIVERY_EXTERNAL_PROVIDERS_ENABLED=false` --
    // the `.env.example`/canary/recovery/ephemeral DEFAULT) stayed blocked forever, even once the
    // customer typed a genuine free-zone address with no GPS -- the most common POS flow. Fixed:
    // `priorNonFreeEvidence` now requires evidence that is GENUINELY "proven not free":
    //   - `OUT_OF_COVERAGE` or `AUTO_PRICED` -- a real distance/route was actually computed and
    //     it was not free. This is the only part of "any non-LOCAL_FREE status" that is actually
    //     proof.
    //   - a `null` status with real prior coordinates/distance (BYPASS 3, preserved as-is).
    //   - the previous `deliveryPricingBreakdown` carries THIS guard's own sticky marker
    //     (`SPATIAL_REVERIFICATION_REQUIRED`, written below) -- keeps BYPASS 2's stickiness
    //     without over-firing on `NEEDS_ADDRESS_CORRECTION`/`PROVIDER_UNAVAILABLE` from any
    //     unrelated cause (no address yet, ambiguous zone text, a geocoding/routing provider
    //     outage, etc.), which must remain escapable the moment real evidence (or a normal
    //     alias-only address) arrives.
    const previousBreakdown = input.existing?.deliveryPricingBreakdown;
    const previousBreakdownHasStickyMarker =
      Array.isArray(previousBreakdown) &&
      previousBreakdown.some(
        (item) =>
          item != null &&
          typeof item === 'object' &&
          (item as { code?: unknown }).code === 'SPATIAL_REVERIFICATION_REQUIRED',
      );
    const previousTextualFixedZone = input.existing?.deliveryPricingStatus === 'AUTO_PRICED' &&
      input.existing?.deliveryLatitude == null && input.existing?.deliveryLongitude == null &&
      input.existing?.deliveryDistanceKm == null && Array.isArray(previousBreakdown) &&
      previousBreakdown.some(item => item != null && typeof item === 'object' &&
        (item as { code?: unknown }).code === 'LOCAL_FIXED_ZONE');
    const priorNonFreeEvidence = Boolean(
      input.existing?.deliveryPricingStatus === 'OUT_OF_COVERAGE' ||
        (input.existing?.deliveryPricingStatus === 'AUTO_PRICED' && !previousTextualFixedZone) ||
        (!input.existing?.deliveryPricingStatus &&
          (input.existing?.deliveryLatitude != null ||
            input.existing?.deliveryLongitude != null ||
            input.existing?.deliveryDistanceKm != null)) ||
        previousBreakdownHasStickyMarker,
    );
    const spatialReverificationMissing =
      coordinateResolution.source !== 'EXPLICIT_PAIR' && priorNonFreeEvidence;
    const localFreeWithoutReverification =
      spatialReverificationMissing &&
      (pricing.pricingStatus === 'LOCAL_FREE' || pricing.reasonCode === 'LOCAL_FIXED_ZONE') &&
      !pricing.providerUsage.geocodingProvider;

    const effectivePricingStatus = localFreeWithoutReverification ? 'NEEDS_ADDRESS_CORRECTION' : pricing.pricingStatus;
    const effectiveRequiresManualQuote = localFreeWithoutReverification ? true : pricing.requiresManualQuote;
    const effectiveConfidence = localFreeWithoutReverification ? 'LOW' : pricing.confidence;
    const effectiveSuggestedFee = localFreeWithoutReverification ? null : pricing.suggestedFee;
    const effectiveZoneLabel = localFreeWithoutReverification ? null : pricing.zoneLabel;
    const effectiveBreakdown = localFreeWithoutReverification
      ? [
          {
            code: 'SPATIAL_REVERIFICATION_REQUIRED',
            label:
              'Se requiere re-verificar la ubicación: el pedido tenía evidencia previa de estar fuera de la zona gratis y el cambio de referencia solo coincidió con un alias textual de zona, sin coordenadas nuevas ni geocodificación exitosa que lo confirme.',
            amount: 0,
            metadata: {
              previousPricingStatus: input.existing?.deliveryPricingStatus ?? null,
              rawEngineStatus: pricing.pricingStatus,
            },
          },
        ]
      : pricing.breakdown;

    const deliveryFee = new Prisma.Decimal(localFreeWithoutReverification ? 0 : pricing.finalFee ?? 0);
    const deliveryZoneLabel = effectiveZoneLabel;
    const deliveryFeeSuggested = effectiveSuggestedFee != null ? new Prisma.Decimal(effectiveSuggestedFee) : null;
    const deliveryEstimatedMinutes = pricing.estimatedMinutes != null ? new Prisma.Decimal(pricing.estimatedMinutes) : null;
    const deliveryDistanceKm =
      pricing.distanceKm != null
        ? new Prisma.Decimal(pricing.distanceKm)
        : !referenceChanged && input.existing?.deliveryDistanceKm != null
          ? new Prisma.Decimal(input.existing.deliveryDistanceKm)
          : null;

    const deliveryCustomer = await tx.deliveryCustomer.upsert({
      where: { phone: normalizedPhone },
      update: {
        fullName: input.customerName?.trim() || undefined,
        defaultAddress: rawReference ?? undefined,
        defaultReference: rawReference ?? undefined,
        lastLatitude: latitude != null ? new Prisma.Decimal(latitude) : undefined,
        lastLongitude: longitude != null ? new Prisma.Decimal(longitude) : undefined,
        lastZoneLabel: deliveryZoneLabel ?? undefined,
        lastDistanceKm: deliveryDistanceKm ?? undefined,
        lastLocationAt: latitude != null && longitude != null ? new Date() : undefined,
      },
      create: {
        phone: normalizedPhone,
        fullName: input.customerName?.trim() || null,
        defaultAddress: rawReference,
        defaultReference: rawReference,
        lastLatitude: latitude != null ? new Prisma.Decimal(latitude) : null,
        lastLongitude: longitude != null ? new Prisma.Decimal(longitude) : null,
        lastZoneLabel: deliveryZoneLabel,
        lastDistanceKm: deliveryDistanceKm,
        lastLocationAt: latitude != null && longitude != null ? new Date() : null,
      },
    });

    return {
      deliveryCustomerId: deliveryCustomer.id,
      deliveryDestinationProvenance: pricing.canCheckout && !effectiveRequiresManualQuote
        ? hasGeocodedPair ? 'SERVER_GEOCODING'
          : explicitPair ? pricing.verifiedSelection ?? 'CHECKOUT_COORDINATES'
          : coordinateResolution.source === 'EXISTING_PAIR' ? input.existing?.deliveryDestinationProvenance ?? null
          : effectivePricingStatus === 'LOCAL_FREE' ? 'FREE_ZONE_TEXT'
          : pricing.reasonCode === 'LOCAL_FIXED_ZONE' ? 'CHECKOUT_ADDRESS' : null
        : null,
      deliveryAddressNormalized: normalizedAddress ?? rawReference,
      deliveryLatitude: latitude != null ? new Prisma.Decimal(latitude) : null,
      deliveryLongitude: longitude != null ? new Prisma.Decimal(longitude) : null,
      deliveryDistanceKm,
      deliveryZoneLabel,
      deliveryFee,
      deliveryFeeSuggested,
      deliveryFeeEdited: pricing.manualEdited,
      deliveryFeeEditReason: pricing.manualEditReason,
      deliveryPricingStatus: effectivePricingStatus,
      deliveryPricingConfidence: effectiveConfidence,
      deliveryPricingBreakdown: effectiveBreakdown as Prisma.InputJsonValue,
      deliveryCalculationVersion: pricing.calculationVersion,
      deliveryRequiresManualQuote: effectiveRequiresManualQuote,
      deliveryRouteProvider: pricing.providerUsage.routingProvider ?? input.existing?.deliveryRouteProvider ?? null,
      deliveryWeatherProvider: pricing.providerUsage.weatherProvider ?? input.existing?.deliveryWeatherProvider ?? null,
      deliveryGeocodingProvider: pricing.providerUsage.geocodingProvider ?? input.existing?.deliveryGeocodingProvider ?? null,
      deliveryEstimatedMinutes,
      deliveryPricingAuditId: pricing.auditId ?? null,
      deliveryLocationSource:
        latitude != null && longitude != null
          ? hasGeocodedPair ? pricing.providerUsage.geocodingProvider ?? 'server_geocoding'
            : explicitPair ? pricing.verifiedSelection === 'GOOGLE_PLACE' ? 'google'
              : pricing.verifiedSelection === 'ORS_PLACE' ? 'openrouteservice' : 'checkout_coordinates'
            : input.existing?.deliveryLocationSource ?? null
          : 'address_zone_estimate',
      // RULE 2 fix (fix/delivery-destination-rule1-rule2-reintegration-20261007): the previous
      // ternary stamped `new Date()` whenever ANY pair was present — including a pair CARRIED
      // FORWARD unchanged from `existing` (misrepresenting when it was actually captured) — and,
      // worse, fell back to the OLD `input.existing.deliveryLocationReceivedAt` whenever
      // `latitude`/`longitude` were `null` — a dangling anchor timestamp claiming a GPS fix was
      // captured at time T while no coordinates exist at all (e.g. right after a SPATIAL edit
      // discarded them per RULE 3/5). The anchor must travel WITH the coordinate pair, never
      // survive independently of it:
      //   EXPLICIT_PAIR -> a genuinely new capture event this turn -> fresh timestamp.
      //   EXISTING_PAIR -> unchanged evidence carried forward -> PRESERVE the original timestamp.
      //   NONE          -> no usable pair this revision -> no anchor may survive -> null.
      deliveryLocationReceivedAt:
        explicitPair || hasGeocodedPair
          ? new Date()
          : coordinateResolution.source === 'EXISTING_PAIR'
            ? input.existing?.deliveryLocationReceivedAt
              ? new Date(input.existing.deliveryLocationReceivedAt)
              : null
            : null,
      // Surfaced for the real call sites (`create`/`update`) to audit-log a RULE 1 violation
      // attempt instead of it happening invisibly (fail-closed auditability, not a pricing input).
      coordinatePairDiscarded: coordinateResolution.partialCoordinateDiscarded,
      coordinatePairDiscardedAxis: coordinateResolution.discardedAxis,
    };
  }

  private async restoreSaleStockForReopen(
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
    void items;
    await restoreSaleStockFromEvidence(tx, saleId, actorId, 'order_reopen');
    await this.auditService.log({
      userId: actorId,
      action: 'INVENTORY_RETURN_FOR_ORDER_REOPEN',
      module: 'inventory',
      entity: 'sale',
      entityId: saleId,
      before: { stockImpact: 'consumed' },
      after: { stockImpact: 'restored', basis: 'original_debit_evidence' },
      metadata: { transactional: true, source: 'order_reopen' },
    }, tx);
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
      case OrderTicketType.TAKEAWAY:
        return 'MOSTRADOR';
      case OrderTicketType.DELIVERY:
        return 'DOMICILIO';
      case OrderTicketType.COUNTER:
      default:
        return 'MOSTRADOR';
    }
  }

  private isOrderNumberConflict(error: unknown) {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      Array.isArray(error.meta?.target) &&
      error.meta.target.includes('number')
    );
  }


  private formatCurrency(value: number) {
    return new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency: 'COP',
      maximumFractionDigits: 0,
    }).format(value);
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

  async estimateDeliveryFee(params: { lat?: string; lng?: string; address?: string }) {
    return this.deliveryPricingService.estimate({
      addressText: params.address,
      latitude: params.lat ? Number(params.lat) : null,
      longitude: params.lng ? Number(params.lng) : null,
    });
  }

  async findDeliveryCustomer(phone?: string, name?: string) {
    // 1. Buscar por teléfono normalizado (prioridad máxima)
    if (phone) {
      const normalized = normalizePhone(phone);
      if (normalized) {
        const byPhoneNorm = await this.prisma.deliveryCustomer.findFirst({
          where: { phoneNormalized: normalized },
        });
        if (byPhoneNorm) return byPhoneNorm;
      }
      // Fallback: búsqueda parcial por phone original
      const digits = phone.replace(/\D/g, '');
      if (digits.length >= 7) {
        const byPhonePartial = await this.prisma.deliveryCustomer.findFirst({
          where: { phone: { contains: digits.slice(-10) } },
        });
        if (byPhonePartial) return byPhonePartial;
      }
    }

    // 2. Buscar por nombre normalizado
    if (name && name.length >= 3) {
      const normalizedName = normalizeSearchText(name);
      if (normalizedName) {
        const byName = await this.prisma.deliveryCustomer.findFirst({
          where: { fullNameNormalized: { contains: normalizedName } },
          orderBy: { updatedAt: 'desc' },
        });
        if (byName) return byName;
      }
    }

    return null;
  }

  async searchCustomers(q: string) {
    if (!q || q.length < 2) return [];

    const normalized = normalizeSearchText(q);
    const digits = q.replace(/\D/g, '');

    const results = await this.prisma.deliveryCustomer.findMany({
      where: {
        OR: [
          // Teléfono exacto normalizado
          ...(digits.length >= 7 ? [{ phoneNormalized: { contains: digits.slice(-10) } }] : []),
          // Teléfono original contiene
          ...(digits.length >= 7 ? [{ phone: { contains: digits.slice(-10) } }] : []),
          // Nombre normalizado contiene
          ...(normalized.length >= 3 ? [{ fullNameNormalized: { contains: normalized } }] : []),
          // Dirección normalizada contiene
          ...(normalized.length >= 3 ? [{ defaultAddressNormalized: { contains: normalized } }] : []),
        ].filter(Boolean),
      },
      take: 10,
      orderBy: { updatedAt: 'desc' },
    });

    return results;
  }

  async findOrCreateCustomer(dto: { fullName?: string; phone?: string; defaultAddress?: string }) {
    let customer = null;

    // 1. Buscar por teléfono normalizado
    if (dto.phone) {
      customer = await this.findDeliveryCustomer(dto.phone);
    }

    // 2. Si no hay teléfono o no se encontró, buscar por nombre + dirección
    if (!customer && dto.fullName && dto.fullName.length >= 3) {
      const normalizedName = normalizeSearchText(dto.fullName);
      const where: Prisma.DeliveryCustomerWhereInput = {
        fullNameNormalized: { contains: normalizedName },
      };
      if (dto.defaultAddress) {
        const normalizedAddr = normalizeAddrForCustomer(dto.defaultAddress);
        if (normalizedAddr) {
          where.defaultAddressNormalized = { contains: normalizedAddr };
        }
      }
      customer = await this.prisma.deliveryCustomer.findFirst({ where, orderBy: { updatedAt: 'desc' } });
    }

    // 3. Crear o actualizar
    if (customer) {
      // Actualizar campos vacíos con datos nuevos (sin sobrescribir datos buenos)
      const updates: Prisma.DeliveryCustomerUpdateInput = {};
      if (dto.fullName && (!customer.fullName || customer.fullName.length < 2)) {
        updates.fullName = dto.fullName;
        updates.fullNameNormalized = normalizeSearchText(dto.fullName);
      }
      if (dto.defaultAddress && (!customer.defaultAddress || customer.defaultAddress.length < 5)) {
        updates.defaultAddress = dto.defaultAddress;
        updates.defaultAddressNormalized = normalizeAddrForCustomer(dto.defaultAddress);
      }
      if (dto.phone && !customer.phone) {
        updates.phone = dto.phone;
        updates.phoneNormalized = normalizePhone(dto.phone);
      }
      if (Object.keys(updates).length > 0) {
        customer = await this.prisma.deliveryCustomer.update({
          where: { id: customer.id },
          data: updates,
        });
      }
      return { customer, created: false };
    }

    // 4. Crear nuevo cliente - validar mínimo de datos
    const phoneNormalized = dto.phone ? normalizePhone(dto.phone) : null;
    if (!phoneNormalized && (!dto.fullName || dto.fullName.length < 2)) {
      return null; // insuficientes datos
    }

    // Verificar anti-duplicado por phoneNormalized antes de crear
    if (phoneNormalized) {
      const existing = await this.prisma.deliveryCustomer.findFirst({
        where: { phoneNormalized },
      });
      if (existing) {
        return { customer: existing, created: false };
      }
    }

    const newCustomer = await this.prisma.deliveryCustomer.create({
      data: {
        fullName: dto.fullName || null,
        fullNameNormalized: dto.fullName ? normalizeSearchText(dto.fullName) : null,
        phone: dto.phone || `pending-${Date.now()}`,
        phoneNormalized,
        defaultAddress: dto.defaultAddress || null,
        defaultAddressNormalized: dto.defaultAddress ? normalizeAddrForCustomer(dto.defaultAddress) : null,
      },
    });

    return { customer: newCustomer, created: true };
  }

  async upsertDeliveryCustomer(dto: { phone: string; fullName?: string; address?: string }) {
    if (!dto.phone) return null;
    return this.prisma.deliveryCustomer.upsert({
      where: { phone: dto.phone },
      update: {
        ...(dto.fullName ? { fullName: dto.fullName } : {}),
        ...(dto.address ? { defaultAddress: dto.address } : {}),
      },
      create: {
        phone: dto.phone,
        fullName: dto.fullName ?? null,
        defaultAddress: dto.address ?? null,
      },
    });
  }
}
