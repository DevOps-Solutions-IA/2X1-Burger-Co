import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { adjustmentOperationSnapshot, createGlobalAdjustmentActor, createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { OrdersService } from './orders.service';

describe('Owner delivery catalog in commercial order and checkout', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  beforeAll(async () => {
    const database = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app; prisma = testApp.prisma; orders = app.get(OrdersService);
    const [identity] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    expect(identity?.name).toBe(database);
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));
  const address = 'Anturios';
  it('creates, applies surcharge, discount, preserves fee on normal edit and charges corrected amount once', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const original = await orders.create({ type: 'DELIVERY', customerName: 'Fixture',
      customerPhone: '3000000000', deliveryReference: address, catalogNeighborhood: address,
      expectedDeliveryFee: 5000, items: f.items }, f.actor);
    expect(Number(original.deliveryFee)).toBe(5000);
    expect(Number(original.subtotal)).toBe(40000);
    const adjusted = await orders.update(original.id, { expectedRevision: original.revision,
      catalogNeighborhood: address, catalogManualFee: 7000, catalogManualReason: 'Lluvia', expectedDeliveryFee: 7000 }, f.actor);
    expect(Number(adjusted.deliveryFee)).toBe(7000);
    expect(Number(adjusted.subtotal)).toBe(42000);
    expect(Number(adjusted.deliveryFeeSuggested)).toBe(5000);
    expect(adjusted.deliveryFeeEdited).toBe(true);
    expect(adjusted.deliveryDestinationRevision).toBe(original.deliveryDestinationRevision);
    const discount = await orders.update(original.id, { expectedRevision: adjusted.revision,
      catalogNeighborhood: address, catalogManualFee: 4000, catalogManualReason: 'Descuento', expectedDeliveryFee: 4000 }, f.actor);
    expect(Number(discount.subtotal)).toBe(39000);
    const stable = await orders.update(original.id, { expectedRevision: discount.revision, notes: 'Fixture',
      expectedDeliveryFee: 4000 }, f.actor);
    expect(Number(stable.deliveryFee)).toBe(4000);
    expect(stable.deliveryFeeEditReason).toBe('Descuento');
    expect(await prisma.auditLog.count({ where: {entityId: original.id, action: 'DELIVERY_NEIGHBORHOOD_TARIFF_UPDATED'} })).toBe(2);
    const audit = await prisma.deliveryPricingAudit.findFirstOrThrow({where:{orderTicketId: original.id, manualEditReason: 'Descuento'}});
    expect(Number(audit.finalFee)).toBe(4000);
    expect(audit.operatorId).toBe(f.actor.sub);
    expect(audit.destinationRevision).toBe(stable.deliveryDestinationRevision);
    const paid = await orders.checkout(original.id, {expectedRevision: stable.revision,
      payments: [{paymentMethodId: f.payment.id, amount: 39000}]}, f.actor.sub, f.actor.permissions);
    expect(paid.order.status).toBe('PAID');
    expect(await prisma.sale.count()).toBe(1);
    const before = await adjustmentOperationSnapshot(prisma);
    await expect(orders.update(original.id, {catalogNeighborhood: address, catalogManualFee: 1,
      catalogManualReason: 'Fixture', expectedRevision: paid.order.revision}, f.actor)).rejects.toThrow();
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });
  it('rejects missing zone ten tariff and stale expected amount; accepts explicit manual confirmation', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const dto = { type: 'DELIVERY' as const, customerPhone: '3000000000', customerName: 'Fixture',
      deliveryReference: 'Alegra', catalogNeighborhood: 'Alegra', items: f.items };
    await expect(orders.create(dto, f.actor)).rejects.toThrow();
    await expect(orders.create({...dto, catalogManualFee: 6000, catalogManualReason: 'Fixture', expectedDeliveryFee: 5000}, f.actor)).rejects.toThrow();
    expect(await prisma.orderTicket.count()).toBe(0);
    const saved = await orders.create({...dto, catalogManualFee: 6000, catalogManualReason: 'Fixture', expectedDeliveryFee: 6000}, f.actor);
    expect(saved.deliveryFeeSuggested).toBeNull();
    expect(Number(saved.deliveryFee)).toBe(6000);
    expect(Number(saved.subtotal)).toBe(41000);
  });
  it('rejects unprivileged fee changes without altering the order', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const order = await orders.create({type:'DELIVERY', customerPhone:'3000000000', customerName:'Fixture',
      deliveryReference: address, catalogNeighborhood: address, items:f.items}, f.actor);
    await expect(orders.update(order.id, {catalogNeighborhood: address, catalogManualFee: 0,
      catalogManualReason: 'Fixture'}, waiter)).rejects.toMatchObject({status:403});
    expect(Number((await prisma.orderTicket.findUniqueOrThrow({where:{id:order.id}})).deliveryFee)).toBe(5000);
  });
});
