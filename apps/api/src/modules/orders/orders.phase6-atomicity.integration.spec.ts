import type { INestApplication } from '@nestjs/common';
import {
  DeliveryIssueStatus,
  DeliveryIssueType,
  DeliveryLocationInboxStatus,
  DeliveryWorkflowStatus,
  OperationalAlertStatus,
  OrderTicketStatus,
  OrderTicketType,
} from '@prisma/client';
import { DeliveryExternalDataService } from '../../delivery/providers/delivery-external-data.service';
import type { AuthUser } from '../../common/types/auth-user.type';
import { DeliveryWorkflowService } from '../delivery-operations/delivery-workflow.service';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase, seedTestData } from '../../tests/helpers/test-data';
import { OrdersService } from './orders.service';
import { DeliveryWorkflowConsequenceWorker } from './delivery-workflow-consequence.worker';

describe('OrdersService Phase 6 delivery/location atomicity', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let workflow: DeliveryWorkflowService;
  let consequenceWorker: DeliveryWorkflowConsequenceWorker;

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!process.env.DATABASE_URL?.includes('_test')) {
      throw new Error('Orders Phase 6 atomicity tests require an isolated _test database.');
    }
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    orders = app.get(OrdersService);
    workflow = app.get(DeliveryWorkflowService);
    consequenceWorker = app.get(DeliveryWorkflowConsequenceWorker);
  });

  afterAll(async () => closeTestApp(app));

  beforeEach(async () => resetDatabase(prisma));

  function actor(user: { id: string; email: string; fullName: string }): AuthUser {
    return {
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      sessionVersion: 0,
      roles: ['admin'],
      permissions: ['delivery.update'],
    };
  }

  async function createDeliveryOrder(options?: {
    workflowStatus?: DeliveryWorkflowStatus;
    workflowVersion?: number;
    status?: OrderTicketStatus;
    assignedRiderId?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    deliveryFee?: number;
    subtotal?: number;
  }) {
    const seed = await seedTestData(prisma);
    const cashSession = await prisma.cashSession.create({
      data: { openedById: seed.adminUser.id, openingAmount: 0 },
    });
    const order = await prisma.orderTicket.create({
      data: {
        number: `P6-ATOMIC-${Date.now()}-${Math.random()}`,
        type: OrderTicketType.DELIVERY,
        status: options?.status ?? OrderTicketStatus.SERVED,
        cashSessionId: cashSession.id,
        createdById: seed.adminUser.id,
        assignedRiderId:
          options && 'assignedRiderId' in options
            ? options.assignedRiderId
            : seed.deliveryUser.id,
        deliveryWorkflowStatus: options?.workflowStatus ?? DeliveryWorkflowStatus.ASSIGNED,
        deliveryWorkflowVersion: options?.workflowVersion ?? 0,
        customerName: 'Cliente Atomicidad',
        customerPhone: '3215550199',
        deliveryReference: 'Dirección comercial confirmada',
        deliveryDestinationProvenance:
          options?.latitude != null && options.longitude != null ? 'CHECKOUT_COORDINATES' : null,
        deliveryDestinationRevision: 1,
        deliveryLatitude: options?.latitude,
        deliveryLongitude: options?.longitude,
        deliveryLocationSource:
          options?.latitude != null && options.longitude != null ? 'commercial_quote' : null,
        deliveryFee: options?.deliveryFee ?? 5_000,
        subtotal: options?.subtotal ?? 30_000,
      },
    });
    return { seed, order, actor: actor(seed.adminUser) };
  }

  it('rejects delivery fulfillment changes before mutating workflow or commercial truth', async () => {
    const fixture = await createDeliveryOrder({
      workflowStatus: DeliveryWorkflowStatus.ASSIGNED,
      workflowVersion: 4,
      deliveryFee: 5_000,
      subtotal: 30_000,
    });

    await expect(orders.update(
      fixture.order.id,
      { type: 'TAKEAWAY', notes: 'No debe persistirse.' },
      fixture.actor,
    )).rejects.toMatchObject({
      response: { code: 'DELIVERY_FULFILLMENT_CHANGE_REQUIRES_GOVERNED_TRANSITION' },
    });

    const unchanged = await prisma.orderTicket.findUniqueOrThrow({
      where: { id: fixture.order.id },
    });
    expect(unchanged).toMatchObject({
      type: OrderTicketType.DELIVERY,
      deliveryWorkflowStatus: DeliveryWorkflowStatus.ASSIGNED,
      deliveryWorkflowVersion: 4,
      revision: 0,
      notes: null,
    });
    expect(Number(unchanged.deliveryFee)).toBe(5_000);
    expect(Number(unchanged.subtotal)).toBe(30_000);
    expect(await prisma.deliveryWorkflowEvent.count({
      where: { orderTicketId: fixture.order.id },
    })).toBe(0);
  });

  it('rejects conversion into delivery before creating unversioned workflow state', async () => {
    const fixture = await createDeliveryOrder();
    const takeaway = await prisma.orderTicket.create({
      data: {
        number: `P6-TAKEAWAY-${Date.now()}`,
        type: OrderTicketType.TAKEAWAY,
        status: OrderTicketStatus.SERVED,
        cashSessionId: fixture.order.cashSessionId,
        createdById: fixture.seed.adminUser.id,
        subtotal: 25_000,
      },
    });

    await expect(orders.update(
      takeaway.id,
      { type: 'DELIVERY', deliveryReference: 'No debe persistirse.' },
      fixture.actor,
    )).rejects.toMatchObject({
      response: { code: 'DELIVERY_FULFILLMENT_CHANGE_REQUIRES_GOVERNED_TRANSITION' },
    });

    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: takeaway.id } })).toMatchObject({
      type: OrderTicketType.TAKEAWAY,
      deliveryWorkflowStatus: null,
      deliveryWorkflowVersion: 0,
      deliveryReference: null,
      revision: 0,
    });
    expect(await prisma.deliveryWorkflowEvent.count({ where: { orderTicketId: takeaway.id } })).toBe(0);
  });

  it('keeps delivery workflow authority untouched during a generic order edit', async () => {
    const fixture = await createDeliveryOrder({
      workflowStatus: DeliveryWorkflowStatus.IN_TRANSIT,
      workflowVersion: 7,
    });
    const statusUpdatedAt = new Date('2026-08-09T03:00:00.000Z');
    const dispatchedAt = new Date('2026-08-09T03:01:00.000Z');
    await prisma.orderTicket.update({
      where: { id: fixture.order.id },
      data: { deliveryStatusUpdatedAt: statusUpdatedAt, deliveryDispatchedAt: dispatchedAt },
    });

    await orders.update(fixture.order.id, { notes: 'Nota comercial sin transición.' }, fixture.actor);

    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: fixture.order.id } })).toMatchObject({
      deliveryWorkflowStatus: DeliveryWorkflowStatus.IN_TRANSIT,
      deliveryWorkflowVersion: 7,
      deliveryStatusUpdatedAt: statusUpdatedAt,
      deliveryDispatchedAt: dispatchedAt,
      assignedRiderId: fixture.seed.deliveryUser.id,
      notes: 'Nota comercial sin transición.',
    });
    expect(await prisma.deliveryWorkflowEvent.count({ where: { orderTicketId: fixture.order.id } })).toBe(0);
  });

  it('recovers rider assignment audit and alert after a persisted transition', async () => {
    const fixture = await createDeliveryOrder({
      workflowStatus: DeliveryWorkflowStatus.PENDING_ASSIGNMENT,
      assignedRiderId: null,
    });
    await workflow.transition({
      orderTicketId: fixture.order.id,
      expectedVersion: 0,
      toStatus: DeliveryWorkflowStatus.ASSIGNED,
      assignedRiderId: fixture.seed.deliveryUser.id,
      actorId: fixture.seed.adminUser.id,
      reasonCode: 'FAULT_AFTER_RIDER_ASSIGNMENT_EVENT',
      idempotencyKey: `delivery:assign:${fixture.order.id}:0:${fixture.seed.deliveryUser.id}`,
      sanitizedMetadata: {
        previousAssignedRiderId: null,
        assignedRiderId: fixture.seed.deliveryUser.id,
        notes: null,
      },
    });

    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'ASSIGN_DELIVERY_RIDER' },
    })).toBe(0);
    expect(await prisma.operationalAlert.count({
      where: { entityId: fixture.order.id, type: 'DELIVERY_ASSIGNED' },
    })).toBe(0);

    await orders.assignDeliveryRider(
      fixture.order.id,
      { riderId: fixture.seed.deliveryUser.id },
      fixture.actor,
    );
    await orders.assignDeliveryRider(
      fixture.order.id,
      { riderId: fixture.seed.deliveryUser.id },
      fixture.actor,
    );

    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'ASSIGN_DELIVERY_RIDER' },
    })).toBe(1);
    expect(await prisma.operationalAlert.count({
      where: { entityId: fixture.order.id, type: 'DELIVERY_ASSIGNED' },
    })).toBe(1);
    expect(await prisma.deliveryWorkflowEvent.count({
      where: { orderTicketId: fixture.order.id },
    })).toBe(1);
  });

  it('rolls back assignment consequences on fault and resumes them on replay', async () => {
    const fixture = await createDeliveryOrder({
      workflowStatus: DeliveryWorkflowStatus.PENDING_ASSIGNMENT,
      assignedRiderId: null,
    });
    await workflow.transition({
      orderTicketId: fixture.order.id,
      expectedVersion: 0,
      toStatus: DeliveryWorkflowStatus.ASSIGNED,
      assignedRiderId: fixture.seed.deliveryUser.id,
      actorId: fixture.seed.adminUser.id,
      reasonCode: 'FAULT_BEFORE_ASSIGNMENT_CONSEQUENCES',
      idempotencyKey: `delivery:assign:${fixture.order.id}:0:${fixture.seed.deliveryUser.id}`,
    });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION phase6_reject_assignment_alert() RETURNS trigger AS $$
      BEGIN
        IF NEW.type = 'DELIVERY_ASSIGNED' THEN
          RAISE EXCEPTION 'PHASE6_ASSIGNMENT_ALERT_FAULT';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER phase6_reject_assignment_alert_trigger
      BEFORE INSERT ON operational_alerts
      FOR EACH ROW EXECUTE FUNCTION phase6_reject_assignment_alert()
    `);

    try {
      await expect(orders.assignDeliveryRider(
        fixture.order.id,
        { riderId: fixture.seed.deliveryUser.id },
        fixture.actor,
      )).rejects.toThrow();
      expect(await prisma.auditLog.count({
        where: { entityId: fixture.order.id, action: 'ASSIGN_DELIVERY_RIDER' },
      })).toBe(0);
      expect(await prisma.operationalAlert.count({
        where: { entityId: fixture.order.id, type: 'DELIVERY_ASSIGNED' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS phase6_reject_assignment_alert_trigger ON operational_alerts',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS phase6_reject_assignment_alert()');
    }

    await orders.assignDeliveryRider(
      fixture.order.id,
      { riderId: fixture.seed.deliveryUser.id },
      fixture.actor,
    );

    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'ASSIGN_DELIVERY_RIDER' },
    })).toBe(1);
    expect(await prisma.operationalAlert.count({
      where: { entityId: fixture.order.id, type: 'DELIVERY_ASSIGNED' },
    })).toBe(1);
    expect(await prisma.deliveryWorkflowEvent.count({
      where: { orderTicketId: fixture.order.id },
    })).toBe(1);
  });

  it('recovers ISSUE consequences from persisted event facts without request replay', async () => {
    const fixture = await createDeliveryOrder();
    await workflow.transition({
      orderTicketId: fixture.order.id,
      expectedVersion: 0,
      toStatus: DeliveryWorkflowStatus.ISSUE,
      actorId: fixture.seed.adminUser.id,
      reasonCode: 'FAULT_AFTER_DELIVERY_EVENT',
      idempotencyKey: `delivery:fault:${fixture.order.id}:issue`,
      sanitizedMetadata: {
        issueType: DeliveryIssueType.ROUTE_INCIDENT,
        notes: 'Novedad de ruta verificada.',
      },
    });

    expect(await prisma.deliveryIssue.count({ where: { orderTicketId: fixture.order.id } })).toBe(0);
    expect(await prisma.operationalAlert.count({ where: { entityId: fixture.order.id } })).toBe(0);

    await consequenceWorker.runOnce();
    expect(await orders.reconcilePendingDeliveryWorkflowConsequences()).toBe(0);

    expect(await prisma.deliveryIssue.count({ where: { orderTicketId: fixture.order.id } })).toBe(1);
    expect(await prisma.operationalAlert.count({
      where: { entityId: fixture.order.id, type: 'DELIVERY_ISSUE' },
    })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'UPDATE_DELIVERY_WORKFLOW' },
    })).toBe(1);
    expect((await prisma.orderTicket.findUniqueOrThrow({ where: { id: fixture.order.id } })).notes)
      .toBe('Novedad de ruta verificada.');
  });

  it('resumes DELIVERED resolution and alert consequences without duplication', async () => {
    const fixture = await createDeliveryOrder({
      workflowStatus: DeliveryWorkflowStatus.IN_TRANSIT,
    });
    const issue = await prisma.deliveryIssue.create({
      data: {
        orderTicketId: fixture.order.id,
        issueType: DeliveryIssueType.CUSTOMER_UNREACHABLE,
        summary: 'Cliente no disponible.',
        reportedById: fixture.seed.adminUser.id,
      },
    });
    await prisma.operationalAlert.create({
      data: {
        type: 'DELIVERY_ISSUE',
        module: 'deliveries',
        severity: 'CRITICAL',
        title: 'Novedad',
        message: 'Novedad pendiente.',
        entityType: 'order_ticket',
        entityId: fixture.order.id,
        deliveryIssueId: issue.id,
      },
    });
    await workflow.transition({
      orderTicketId: fixture.order.id,
      expectedVersion: 0,
      toStatus: DeliveryWorkflowStatus.DELIVERED,
      actorId: fixture.seed.adminUser.id,
      reasonCode: 'FAULT_AFTER_DELIVERED_EVENT',
      idempotencyKey: `delivery:fault:${fixture.order.id}:delivered`,
    });

    await orders.updateDeliveryWorkflow(
      fixture.order.id,
      { workflowStatus: 'DELIVERED' },
      fixture.actor,
    );
    await orders.updateDeliveryWorkflow(
      fixture.order.id,
      { workflowStatus: 'DELIVERED' },
      fixture.actor,
    );

    expect(await prisma.deliveryIssue.findUniqueOrThrow({ where: { id: issue.id } })).toMatchObject({
      status: DeliveryIssueStatus.RESOLVED,
      resolvedById: fixture.seed.adminUser.id,
    });
    expect(await prisma.operationalAlert.count({
      where: { entityId: fixture.order.id, type: 'DELIVERY_DELIVERED' },
    })).toBe(1);
    expect(await prisma.operationalAlert.findFirstOrThrow({
      where: { entityId: fixture.order.id, type: 'DELIVERY_ISSUE' },
    })).toMatchObject({ status: OperationalAlertStatus.RESOLVED });
  });

  it('coordinates concurrent manual inbox resolution with one order mutation and one alert', async () => {
    const fixture = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    const inbox = await prisma.deliveryLocationInbox.create({
      data: {
        sourceEventKey: `manual:${fixture.order.id}`,
        payloadHash: 'manual-location-hash',
        latitude: 3.2686,
        longitude: -76.5516,
        matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW,
        processedAt: new Date(),
      },
    });
    await prisma.operationalAlert.create({
      data: {
        type: 'DELIVERY_LOCATION_PENDING_REVIEW',
        module: 'deliveries',
        severity: 'WARNING',
        title: 'Ubicación pendiente',
        message: 'Pendiente.',
        entityType: 'delivery_location_inbox',
        entityId: inbox.id,
        deliveryLocationInboxId: inbox.id,
      },
    });

    const results = await Promise.all(Array.from({ length: 4 }, () =>
      orders.resolveDeliveryLocationInbox(inbox.id, { orderId: fixture.order.id }, fixture.actor)));

    expect(new Set(results.map((result) => 'order' in result ? result.order?.id : null))).toEqual(
      new Set([fixture.order.id]),
    );
    expect(await prisma.operationalAlert.count({
      where: { type: 'DELIVERY_LOCATION_RECEIVED', deliveryLocationInboxId: inbox.id },
    })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY' },
    })).toBe(1);
    const persistedInbox = await prisma.deliveryLocationInbox.findUniqueOrThrow({ where: { id: inbox.id } });
    expect(persistedInbox).toMatchObject({
      matchStatus: DeliveryLocationInboxStatus.APPLIED,
      matchedOrderId: fixture.order.id,
      version: 1,
    });
    const persistedOrder = await prisma.orderTicket.findUniqueOrThrow({ where: { id: fixture.order.id } });
    expect(persistedOrder.revision).toBe(1);
    expect(Number(persistedOrder.deliveryFee)).toBe(5_000);
    expect(Number(persistedOrder.subtotal)).toBe(30_000);
  });

  it('keeps an applied location alert recoverable and unique across source-event replay', async () => {
    const fixture = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    const input = {
      sourceEventKey: `location-event:${fixture.order.id}`,
      payloadHash: 'location-event-payload-hash',
      senderPhoneCandidates: ['3215550199'],
      latitude: 3.2686,
      longitude: -76.5516,
    };
    const first = await orders.captureDeliveryLocationFromWhatsapp(input);
    const replay = await orders.captureDeliveryLocationFromWhatsapp(input);

    expect(first.alert?.id).toBeTruthy();
    expect(replay.alert?.id).toBe(first.alert?.id);
    expect(await prisma.operationalAlert.count({
      where: { type: 'DELIVERY_LOCATION_RECEIVED', deliveryLocationInboxId: first.inbox.id },
    })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY' },
    })).toBe(1);
  });

  it('rolls back inbox/order/audit when alert persistence fails and completes on replay', async () => {
    const fixture = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    const input = {
      sourceEventKey: `location-alert-fault:${fixture.order.id}`,
      payloadHash: 'location-alert-fault-payload-hash',
      senderPhoneCandidates: ['3215550199'],
      latitude: 3.2686,
      longitude: -76.5516,
    };
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION phase6_reject_location_alert() RETURNS trigger AS $$
      BEGIN
        IF NEW.type = 'DELIVERY_LOCATION_RECEIVED' THEN
          RAISE EXCEPTION 'PHASE6_ALERT_FAULT';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER phase6_reject_location_alert_trigger
      BEFORE INSERT ON operational_alerts
      FOR EACH ROW EXECUTE FUNCTION phase6_reject_location_alert()
    `);

    try {
      await expect(orders.captureDeliveryLocationFromWhatsapp(input)).rejects.toThrow();
      const pending = await prisma.deliveryLocationInbox.findUniqueOrThrow({
        where: { sourceEventKey: input.sourceEventKey },
      });
      expect(pending).toMatchObject({
        matchStatus: DeliveryLocationInboxStatus.PENDING,
        processedAt: null,
        version: 0,
      });
      expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: fixture.order.id } })).toMatchObject({
        deliveryLatitude: fixture.order.deliveryLatitude,
        deliveryLongitude: fixture.order.deliveryLongitude,
        deliveryLogisticsLatitude: null,
        deliveryLogisticsLongitude: null,
        revision: 0,
      });
      expect(await prisma.auditLog.count({
        where: { entityId: fixture.order.id, action: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS phase6_reject_location_alert_trigger ON operational_alerts');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS phase6_reject_location_alert()');
    }

    const recovered = await orders.captureDeliveryLocationFromWhatsapp(input);
    expect(recovered.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.APPLIED);
    expect(await prisma.operationalAlert.count({
      where: { type: 'DELIVERY_LOCATION_RECEIVED', deliveryLocationInboxId: recovered.inbox.id },
    })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityId: fixture.order.id, action: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY' },
    })).toBe(1);
    expect((await prisma.orderTicket.findUniqueOrThrow({ where: { id: fixture.order.id } })).revision).toBe(1);
  });

  it('freezes the commercial anchor, customer and receipt across repeated observations and metadata edits', async () => {
    const fixture = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    const { order } = fixture;
    const commercialVersion = await orders.getDeliveryCommercialVersion(order.id);
    const pricingAudits = await prisma.deliveryPricingAudit.count();
    const customerCount = await prisma.deliveryCustomer.count();
    const input = { senderPhoneCandidates: ['3215550199'], longitude: -76.5516 };

    const first = await orders.captureDeliveryLocationFromWhatsapp({
      ...input, sourceEventKey: `first:${order.id}`, latitude: 3.2696,
    });
    expect(first.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.APPLIED);
    expect(await prisma.deliveryCustomer.count()).toBe(customerCount);

    const updated = await orders.update(order.id, { notes: 'Nota operativa', customerName: 'Nombre actualizado' }, fixture.actor);
    expect(updated).toMatchObject({
      deliveryLatitude: order.deliveryLatitude,
      deliveryLongitude: order.deliveryLongitude,
      deliveryLocationSource: order.deliveryLocationSource,
      deliveryLocationReceivedAt: order.deliveryLocationReceivedAt,
      deliveryDestinationRevision: 1,
      deliveryFee: order.deliveryFee,
      subtotal: order.subtotal,
    });
    expect(await prisma.deliveryPricingAudit.count()).toBe(pricingAudits);
    expect(await orders.getDeliveryCommercialVersion(order.id)).toBe(commercialVersion);

    const second = await orders.captureDeliveryLocationFromWhatsapp({
      ...input, sourceEventKey: `second:${order.id}`, latitude: 3.2706,
    });
    expect(second.order).toBeNull();
    expect(second.inbox).toMatchObject({
      matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW,
      matchedDestinationRevision: 1,
    });
    const persisted = await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } });
    expect(Number(persisted.deliveryLogisticsLatitude)).toBe(3.2696);
    expect(persisted.deliveryLogisticsReceivedAt).toEqual(first.inbox.receivedAt);
    expect(persisted.deliveryLatitude).toEqual(order.deliveryLatitude);
  });

  it('serializes concurrent receipt replay with a metadata edit in PostgreSQL', async () => {
    const fixture = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    const { order } = fixture;
    const input = {
      sourceEventKey: `concurrent:${order.id}`, payloadHash: 'same-content',
      senderPhoneCandidates: ['3215550199'], latitude: 3.2696, longitude: -76.5516,
    };
    const [first, second] = await Promise.all([
      orders.captureDeliveryLocationFromWhatsapp(input),
      orders.captureDeliveryLocationFromWhatsapp(input),
      orders.update(order.id, { notes: 'Concurrente' }, fixture.actor),
    ]);
    expect(first.inbox.id).toBe(second.inbox.id);
    expect(first.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.APPLIED);
    expect(second.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.APPLIED);
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      deliveryLatitude: order.deliveryLatitude, deliveryDestinationRevision: 1,
      notes: 'Concurrente', revision: 2,
    });
    expect(await prisma.auditLog.count({
      where: { entityId: order.id, action: 'DELIVERY_LOCATION_RECEIVED_LOGISTICS_ONLY' },
    })).toBe(1);
  });

  it('requires review for historical coordinates of unknown provenance without rewriting them', async () => {
    const { order } = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    await prisma.orderTicket.update({
      where: { id: order.id }, data: { deliveryDestinationProvenance: null, deliveryDestinationRevision: 0 },
    });
    await prisma.orderTicket.update({ where: { id: order.id }, data: { deliveryPricingStatus: 'NEEDS_ADDRESS_CORRECTION' } });
    const previousAudits = await prisma.deliveryPricingAudit.count();
    const operator = await prisma.user.findUniqueOrThrow({ where: { id: order.createdById! } });
    await orders.update(order.id, { deliveryReference: order.deliveryReference!, notes: 'Entregar en portería' }, actor(operator));
    expect(await prisma.deliveryPricingAudit.count()).toBe(previousAudits);
    const result = await orders.captureDeliveryLocationFromWhatsapp({
      sourceEventKey: `historical:${order.id}`,
      senderPhoneCandidates: ['3215550199'], latitude: 3.2686, longitude: -76.5516,
    });
    expect(result.order).toBeNull();
    expect(result.inbox).toMatchObject({ matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW });
    expect(result.alert?.metadata).toMatchObject({ conflict: 'COMMERCIAL_DESTINATION_WITHOUT_ANCHOR' });
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      deliveryLatitude: order.deliveryLatitude, deliveryLongitude: order.deliveryLongitude,
      deliveryFee: order.deliveryFee, subtotal: order.subtotal, deliveryLogisticsLatitude: null,
    });
  });

  it.each(['Condados', 'Alborada'])('retains free checkout without GPS for %s after a location review', async (zone) => {
    const seed = await seedTestData(prisma);
    await prisma.cashSession.create({ data: { openedById: seed.adminUser.id, openingAmount: 0 } });
    const operator = actor(seed.adminUser);
    const order = await orders.create({
      type: 'DELIVERY', customerPhone: '3215550199', deliveryReference: zone,
      expectedDeliveryFee: 0, items: [{ productId: seed.burger.id, quantity: 1 }],
    }, operator);
    expect(order).toMatchObject({
      deliveryPricingStatus: 'LOCAL_FREE', deliveryDestinationProvenance: 'FREE_ZONE_TEXT',
      deliveryLatitude: null, deliveryLongitude: null,
    });
    const received = await orders.captureDeliveryLocationFromWhatsapp({
      senderPhoneCandidates: ['3215550199'], latitude: 3.2686, longitude: -76.5516,
    });
    expect(received.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.REQUIRES_REVIEW);
    await orders.checkout(order.id, {
      payments: [{ paymentMethodId: seed.paymentCash.id, amount: Number(order.subtotal) }],
    }, operator.sub, operator.permissions);
    const after = await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id }, include: {
      sale: { include: { payments: true } },
    } });
    expect(after.status).toBe('PAID');
    expect(Number(after.deliveryFee)).toBe(0);
    expect(after.sale?.payments).toHaveLength(1);
    expect(Number(after.sale?.payments[0]?.amount)).toBe(Number(order.subtotal));
  });

  it('persistently anchors a typed address to server geocoding and clears logistics on repricing', async () => {
    const seed = await seedTestData(prisma);
    await prisma.cashSession.create({ data: { openedById: seed.adminUser.id, openingAmount: 0 } });
    const geocodeAddress = jest.fn(async (request: { addressText?: string }) => ({
      provider: 'google', latitude: request.addressText?.includes('Calle 20') ? 3.2806 : 3.2686,
      longitude: -76.5516, confidence: 'HIGH' as const, matchQuality: 'EXACT' as const, warnings: [],
    }));
    const localProvider = DeliveryExternalDataService.createForTesting({
      origin: { latitude: 3.2601, longitude: -76.5405 },
      geocodingProvider: { providerName: 'google', geocodeAddress, reverseGeocode: jest.fn() },
      routingProvider: { providerName: 'fixture-route', getRoute: jest.fn().mockResolvedValue({
        provider: 'fixture-route', distanceKm: 4, durationMinutes: 12, routeConfidence: 'HIGH', warnings: [],
      }) },
    });
    const external = app.get(DeliveryExternalDataService);
    const provider = jest.spyOn(external, 'resolveDeliveryContext')
      .mockImplementation(localProvider.resolveDeliveryContext.bind(localProvider));
    try {
      const operator = actor(seed.adminUser);
      const order = await orders.create({
        type: 'DELIVERY', customerPhone: '3215550199', deliveryReference: 'Calle 10 # 10-11',
        items: [{ productId: seed.burger.id, quantity: 1 }],
      }, operator);
      expect(order).toMatchObject({
        deliveryDestinationProvenance: 'SERVER_GEOCODING', deliveryLocationSource: 'google',
        deliveryDestinationRevision: 1, deliveryPricingStatus: 'AUTO_PRICED',
      });
      expect(Number(order.deliveryLatitude)).toBe(3.2686);
      expect(Number(order.deliveryFee)).toBeGreaterThan(0);
      const receipt = await orders.captureDeliveryLocationFromWhatsapp({
        senderPhoneCandidates: ['3215550199'], latitude: 3.2696, longitude: -76.5516,
      });
      expect(receipt.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.APPLIED);
      const updated = await orders.update(order.id, { deliveryReference: 'Calle 20 # 20-21' }, operator);
      expect(updated).toMatchObject({
        deliveryDestinationProvenance: 'SERVER_GEOCODING', deliveryDestinationRevision: 2,
        deliveryLogisticsLatitude: null, deliveryLogisticsLongitude: null, deliveryLogisticsReceivedAt: null,
      });
      expect(Number(updated.deliveryLatitude)).toBe(3.2806);
      const audits = await prisma.deliveryPricingAudit.findMany({
        where: { orderTicketId: order.id }, orderBy: { destinationRevision: 'asc' },
      });
      expect(audits.map(audit => audit.destinationRevision)).toEqual([1, 2]);
      expect(geocodeAddress).toHaveBeenCalledTimes(2);
    } finally {
      provider.mockRestore();
    }
  });

  it('persists Google selection provenance from the verified candidate and links the pricing revision', async () => {
    const seed = await seedTestData(prisma);
    await prisma.cashSession.create({ data: { openedById: seed.adminUser.id, openingAmount: 0 } });
    const address = 'Calle 10 # 10-11, Jamundí, Colombia';
    const point = { latitude: 3.2686, longitude: -76.5516 };
    const localProvider = DeliveryExternalDataService.createForTesting({
      origin: { latitude: 3.2601, longitude: -76.5405 },
      routingProvider: { providerName: 'fixture-route', getRoute: jest.fn().mockResolvedValue({
        provider: 'fixture-route', distanceKm: 4, durationMinutes: 12, routeConfidence: 'HIGH', warnings: [],
      }) },
    });
    await localProvider['cache'].set({ provider: 'google', cacheType: 'PLACE_DETAILS', cacheKey: 'details-v1:fixture-place' }, {
      provider: 'google', placeId: 'fixture-place', formattedAddress: address, ...point, confidence: 'HIGH',
    }, 1800);
    const flags = {
      DELIVERY_PLACES_PROVIDER: 'google',
      DELIVERY_GOOGLE_PLACES_ENABLED: 'true',
      DELIVERY_GOOGLE_GEOCODING_ENABLED: 'true',
      GOOGLE_MAPS_API_KEY: 'fixture-only',
    };
    const previous = Object.entries(flags).map(([name]) => [name, process.env[name]] as const);
    Object.assign(process.env, flags);
    const provider = jest.spyOn(app.get(DeliveryExternalDataService), 'resolveDeliveryContext')
      .mockImplementation(localProvider.resolveDeliveryContext.bind(localProvider));
    try {
      const dto = {
        type: 'DELIVERY' as const, customerPhone: '3215550199', deliveryReference: address,
        deliveryLatitude: point.latitude, deliveryLongitude: point.longitude,
        deliveryLocationProvider: 'google' as const, deliveryLocationPlaceId: 'fixture-place',
        deliveryLocationFormattedAddress: address,
        items: [{ productId: seed.burger.id, quantity: 1 }],
      };
      await expect(orders.create({ ...dto, deliveryReference: 'Calle 20 # 20-21' }, actor(seed.adminUser)))
        .rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });
      const order = await orders.create(dto, actor(seed.adminUser));
      expect(order).toMatchObject({
        deliveryDestinationProvenance: 'GOOGLE_PLACE', deliveryDestinationRevision: 1,
        deliveryLocationSource: 'google', deliveryPricingStatus: 'AUTO_PRICED',
      });
      expect(Number(order.deliveryLatitude)).toBe(point.latitude);
      expect(await prisma.deliveryPricingAudit.findFirstOrThrow({ where: { orderTicketId: order.id } }))
        .toMatchObject({ destinationRevision: 1, requestJson: { location: { placeId: 'fixture-place' } } });
    } finally {
      provider.mockRestore();
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('applies the inclusive 150 m boundary and rejects the first stored point beyond it', async () => {
    const { order, actor: operator } = await createDeliveryOrder({ latitude: 0, longitude: 0 });
    const exactLatitude = 150 / 111_320;
    const belowBoundary = Math.floor(exactLatitude * 1e7) / 1e7;
    const aboveBoundary = (Math.floor(exactLatitude * 1e7) + 1) / 1e7;
    expect(belowBoundary * 111_320).toBeLessThan(150);
    expect(aboveBoundary * 111_320).toBeGreaterThan(150);
    expect(orders['deliveryLocationReviewReason'](order, exactLatitude, 0)).toBeNull();

    const valid = await orders.captureDeliveryLocationFromWhatsapp({
      senderPhoneCandidates: ['3215550199'], latitude: belowBoundary, longitude: 0,
    });
    expect(valid.inbox.matchStatus).toBe(DeliveryLocationInboxStatus.APPLIED);
    const outside = await orders.captureDeliveryLocationFromWhatsapp({
      senderPhoneCandidates: ['3215550199'], latitude: aboveBoundary, longitude: 0,
    });
    expect(outside.inbox).toMatchObject({
      matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW,
      reviewReason: 'COMMERCIAL_COORDINATES_MISMATCH',
    });
    await expect(orders.resolveDeliveryLocationInbox(outside.inbox.id, { orderId: order.id }, operator))
      .resolves.toMatchObject({ order: null });
    const row = await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } });
    expect(Number(row.deliveryLogisticsLatitude)).toBe(belowBoundary);
    expect(row).toMatchObject({ deliveryLatitude: order.deliveryLatitude, deliveryFee: order.deliveryFee, subtotal: order.subtotal });
    expect(await prisma.operationalAlert.count({ where: { deliveryLocationInboxId: outside.inbox.id } })).toBe(1);
  });

  it('does not rebind an old pending observation to a new commercial revision', async () => {
    const { order, actor: operator } = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    const receipt = await orders.captureDeliveryLocationFromWhatsapp({
      senderPhoneCandidates: ['3215550199'], latitude: 3.272, longitude: -76.5516,
    });
    expect(receipt.inbox).toMatchObject({ matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW, matchedDestinationRevision: 1 });
    await prisma.orderTicket.update({ where: { id: order.id }, data: {
      deliveryDestinationRevision: { increment: 1 },
      deliveryLatitude: receipt.inbox.latitude,
      deliveryLongitude: receipt.inbox.longitude,
    } });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(orders.resolveDeliveryLocationInbox(receipt.inbox.id, { orderId: order.id }, operator))
        .resolves.toMatchObject({ order: null, inbox: {
          matchedDestinationRevision: 1, reviewReason: 'DELIVERY_DESTINATION_CHANGED',
        } });
    }
    expect(await prisma.operationalAlert.count({ where: { deliveryLocationInboxId: receipt.inbox.id } })).toBe(1);
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      deliveryDestinationRevision: 2, deliveryLogisticsLatitude: null, deliveryFee: order.deliveryFee, subtotal: order.subtotal,
    });
  });

  it('fences a receipt that matched while a new destination revision was being committed', async () => {
    const { order } = await createDeliveryOrder({ latitude: 3.2686, longitude: -76.5516 });
    let notifyMatch!: () => void;
    const matched = new Promise<void>(resolve => { notifyMatch = resolve; });
    const resolveMatch = orders['resolveDeliveryLocationMatch'].bind(orders);
    const hook = jest.spyOn(orders as unknown as {
      resolveDeliveryLocationMatch: typeof resolveMatch;
    }, 'resolveDeliveryLocationMatch').mockImplementationOnce((...args) => {
      const decision = resolveMatch(...args);
      notifyMatch();
      return decision;
    });
    let receipt!: ReturnType<OrdersService['captureDeliveryLocationFromWhatsapp']>;
    try {
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${order.id} FOR UPDATE`;
        receipt = orders.captureDeliveryLocationFromWhatsapp({
          senderPhoneCandidates: ['3215550199'], latitude: 3.2687, longitude: -76.5516,
        });
        await Promise.race([matched, receipt]);
        await tx.orderTicket.update({ where: { id: order.id }, data: {
          deliveryDestinationRevision: { increment: 1 }, deliveryLatitude: 3.2687,
        } });
      });
      await expect(receipt).resolves.toMatchObject({ order: null, inbox: {
        reviewReason: 'DELIVERY_DESTINATION_CHANGED', matchedDestinationRevision: 1,
      } });
      expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
        deliveryDestinationRevision: 2, deliveryLogisticsLatitude: null,
        deliveryFee: order.deliveryFee, subtotal: order.subtotal,
      });
    } finally {
      hook.mockRestore();
    }
  });

  it('routes conflicting coordinates to review without changing commercial pricing or coordinates', async () => {
    const fixture = await createDeliveryOrder({
      latitude: 3.2686,
      longitude: -76.5516,
      deliveryFee: 5_000,
      subtotal: 30_000,
    });
    const input = {
      sourceEventKey: `location-conflict:${fixture.order.id}`,
      payloadHash: 'location-conflict-payload-hash',
      senderPhoneCandidates: ['3215550199'],
      latitude: 3.4100,
      longitude: -76.6200,
    };
    const first = await orders.captureDeliveryLocationFromWhatsapp(input);
    const replay = await orders.captureDeliveryLocationFromWhatsapp(input);

    expect(first.order).toBeNull();
    expect(first.inbox).toMatchObject({
      matchStatus: DeliveryLocationInboxStatus.REQUIRES_REVIEW,
      matchedOrderId: fixture.order.id,
      matchedRule: 'coordinate_conflict',
    });
    expect(replay.alert?.id).toBe(first.alert?.id);
    const unchanged = await prisma.orderTicket.findUniqueOrThrow({ where: { id: fixture.order.id } });
    expect(Number(unchanged.deliveryLatitude)).toBe(3.2686);
    expect(Number(unchanged.deliveryLongitude)).toBe(-76.5516);
    expect(Number(unchanged.deliveryFee)).toBe(5_000);
    expect(Number(unchanged.subtotal)).toBe(30_000);
    expect(unchanged.revision).toBe(0);
    expect(await prisma.operationalAlert.count({
      where: { type: 'DELIVERY_LOCATION_PENDING_REVIEW', deliveryLocationInboxId: first.inbox.id },
    })).toBe(1);

    const manualReplay = await orders.resolveDeliveryLocationInbox(
      first.inbox.id,
      { orderId: fixture.order.id },
      fixture.actor,
    );
    expect('order' in manualReplay ? manualReplay.order : undefined).toBeNull();
    expect((await prisma.deliveryLocationInbox.findUniqueOrThrow({ where: { id: first.inbox.id } })).version)
      .toBe(first.inbox.version);
  });
});
