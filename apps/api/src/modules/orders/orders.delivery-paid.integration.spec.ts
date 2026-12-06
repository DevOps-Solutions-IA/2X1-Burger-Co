import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { adjustmentOperationSnapshot, createGlobalAdjustmentActor, createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { OrdersService } from './orders.service';
import { DeliveryExternalDataService } from '../../delivery/providers/delivery-external-data.service';
import { PrismaExternalCache } from '../../delivery/providers/prisma-external-cache';
import { googlePlaceLookup } from '../../delivery/providers/google-place-candidate';

describe('prepaid delivery through the original order authority (isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  beforeAll(async () => {
    const databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    orders = app.get(OrdersService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Disposable database identity mismatch.');
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  async function fixture(prepaid = true) {
    const f = await createGlobalAdjustmentFixture(prisma);
    const rider = await createGlobalAdjustmentActor(prisma, 'delivery');
    const ticket = await prisma.orderTicket.create({ data: {
      number: `PREPAID-${randomUUID()}`, type: 'DELIVERY', cashSessionId: f.cashSession.id,
      status: prepaid ? 'OPEN' : 'PAYMENT_PENDING',
      createdById: f.actor.sub, deliveryWorkflowStatus: 'PENDING_ASSIGNMENT',
      customerName: 'Isolated recipient', customerPhone: '3000000000', deliveryReference: 'Isolated fixture address',
      deliveryFee: 5000, subtotal: 40000,
      deliveryPricingStatus: 'AUTO_PRICED', deliveryCalculationVersion: 'isolated-fixture-v1',
      deliveryPricingBreakdown: { source: 'isolated-paid-delivery-fixture', finalFee: 5000 },
      items: { create: f.products.map(product => ({ productId: product.id, quantity: 1,
        unitPrice: product.salePrice, totalPrice: product.salePrice, notes: 'Fixture item note' })) },
    } });
    const paid = prepaid ? await orders.checkout(ticket.id,
      { payments: [{ paymentMethodId: f.payment.id, amount: 40000 }] }, f.actor.sub, f.actor.permissions) : null;
    return { ...f, rider, paid, ticket };
  }

  it.each([true, false])('serves then delivers with prepaid=%s without changing payments, cash or stock', async prepaid => {
    const f = await fixture(prepaid);
    const financial = await adjustmentOperationSnapshot(prisma);
    const active = await orders.findDeliveryActive(f.rider);
    expect(active.map(order => order.id)).toContain(f.ticket.id);
    expect(active.find(order => order.id === f.ticket.id)?.items[0]?.notes).toBe('Fixture item note');

    await orders.assignDeliveryRider(f.ticket.id, { riderId: f.rider.sub }, f.actor);
    await expect(orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, f.rider))
      .rejects.toMatchObject({ status: 409, response: { code: 'ORDER_NOT_READY' } });
    const beforeServe = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.ticket.id } });
    await orders.transitionKitchen(f.ticket.id, { action: 'MARK_SERVED', expectedRevision: beforeServe.revision }, f.actor);
    await orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, f.rider);
    await orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'DELIVERED' }, f.rider);
    const delivered = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.ticket.id } });
    expect(delivered.status).toBe(prepaid ? 'PAID' : 'PAYMENT_PENDING');
    expect(delivered.deliveryWorkflowStatus).toBe('DELIVERED');
    expect(delivered.deliveryWorkflowVersion).toBe(3);
    expect(delivered.servedAt).not.toBeNull();
    expect((await orders.findDeliveryActive(f.rider)).map(order => order.id)).not.toContain(f.ticket.id);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
    const eventCount = await prisma.deliveryWorkflowEvent.count({ where: { orderTicketId: f.ticket.id } });
    await orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'DELIVERED' }, f.rider);
    expect(await prisma.deliveryWorkflowEvent.count({ where: { orderTicketId: f.ticket.id } })).toBe(eventCount);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
  });

  it('preserves a canonical Google candidate through creation, payment, preparation and delivery (synthetic provider evidence)', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const rider = await createGlobalAdjustmentActor(prisma, 'delivery');
    const cache = new PrismaExternalCache(prisma);
    const placeId = 'SyntheticPrecisionG08';
    const address = 'Synthetic address number 10';
    const point = { latitude: 3.2654321, longitude: -76.5432109 };
    const flags = { DELIVERY_PLACES_PROVIDER: 'google', DELIVERY_GOOGLE_PLACES_ENABLED: 'true',
      DELIVERY_GOOGLE_GEOCODING_ENABLED: 'true', GOOGLE_MAPS_API_KEY: 'synthetic-provider-only' };
    const previous = Object.fromEntries(Object.keys(flags).map(key => [key, process.env[key]]));
    Object.assign(process.env, flags);
    await cache.set(googlePlaceLookup(placeId), { provider: 'google', placeId, formattedAddress: address, ...point, confidence: 'HIGH' }, 600);
    const provider = DeliveryExternalDataService.createForTesting({ cache,
      origin: { latitude: 3.2601, longitude: -76.5405 },
      routingProvider: { providerName: 'google', getRoute: jest.fn().mockResolvedValue({
        provider: 'google', distanceKm: 2.33, durationMinutes: 8, routeConfidence: 'HIGH', warnings: [],
      }) },
    });
    const external = jest.spyOn(app.get(DeliveryExternalDataService), 'resolveDeliveryContext')
      .mockImplementation(provider.resolveDeliveryContext.bind(provider));
    try {
      const dto = { type: 'DELIVERY' as const, customerName: 'Synthetic recipient', customerPhone: '3000000000',
        deliveryReference: address, deliveryLocationProvider: 'google', deliveryLocationPlaceId: placeId,
        deliveryLocationFormattedAddress: address, deliveryLatitude: point.latitude, deliveryLongitude: point.longitude,
        items: f.items };
      const before = await adjustmentOperationSnapshot(prisma);
      await expect(orders.create({ ...dto, deliveryLatitude: point.latitude + 0.0000001 }, f.actor))
        .rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
      const order = await orders.create(dto, f.actor);
      expect(order).toMatchObject({ deliveryDestinationProvenance: 'GOOGLE_PLACE', deliveryPricingStatus: 'AUTO_PRICED', deliveryRouteProvider: 'google' });
      expect(Number(order.deliveryLatitude)).toBe(point.latitude);
      expect(Number(order.deliveryLongitude)).toBe(point.longitude);
      const fee = Number(order.deliveryFee);
      expect(fee).toBeGreaterThan(0);
      expect(Number(order.subtotal)).toBe(35000 + fee);
      const audit = await prisma.deliveryPricingAudit.findFirstOrThrow({ where: { orderTicketId: order.id } });
      expect(Number(audit.finalFee)).toBe(fee);
      const payment = { payments: [{ paymentMethodId: f.payment.id, amount: Number(order.subtotal) }] };
      await orders.checkout(order.id, payment, f.actor.sub, f.actor.permissions);
      const financial = await adjustmentOperationSnapshot(prisma);
      expect(financial.sales.length - before.sales.length).toBe(1);
      expect(financial.payments.length - before.payments.length).toBe(1);
      expect(Number(financial.payments.at(-1)?.amount)).toBe(35000 + fee);
      for (const product of f.products) expect(Number(financial.products.find(p => p.id === product.id)?.currentStock)).toBe(19);
      await expect(orders.checkout(order.id, payment, f.actor.sub, f.actor.permissions)).rejects.toMatchObject({ status: 400 });
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
      await orders.assignDeliveryRider(order.id, { riderId: rider.sub }, f.actor);
      await expect(orders.updateDeliveryWorkflow(order.id, { workflowStatus: 'IN_TRANSIT' }, rider)).rejects.toMatchObject({ status: 409 });
      const current = await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } });
      await orders.transitionKitchen(order.id, { action: 'MARK_SERVED', expectedRevision: current.revision }, f.actor);
      await orders.updateDeliveryWorkflow(order.id, { workflowStatus: 'IN_TRANSIT' }, rider);
      await orders.updateDeliveryWorkflow(order.id, { workflowStatus: 'DELIVERED' }, rider);
      expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: 'PAID', deliveryWorkflowStatus: 'DELIVERED' });
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
    } finally {
      external.mockRestore();
      for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  });

  it('retains cancellation and rider ownership guards for paid tickets', async () => {
    const f = await fixture();
    await orders.assignDeliveryRider(f.ticket.id, { riderId: f.rider.sub }, f.actor);
    const stranger = await createGlobalAdjustmentActor(prisma, 'delivery');
    await expect(orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, stranger))
      .rejects.toMatchObject({ status: 409 });
    await prisma.orderTicket.update({ where: { id: f.ticket.id }, data: { status: 'CANCELLED' } });
    const financial = await adjustmentOperationSnapshot(prisma);
    await expect(orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, f.rider))
      .rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
  });
});
