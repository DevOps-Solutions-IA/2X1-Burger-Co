import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaService } from '../../../prisma/prisma.service';
import { createGlobalAdjustmentActor, createGlobalAdjustmentFixture } from '../../../tests/helpers/global-adjustment.fixture';
import { closeTestApp } from '../../../tests/helpers/test-app';
import { CashRegisterService } from '../../cash-register/cash-register.service';
import { OrdersService } from '../../orders/orders.service';
import { AUTOMATIC_NOTICE_POLICY_KEY, sha256 } from './automatic-notice.contract';
import { AutomaticNoticeService } from './automatic-notice.service';
import { AutomaticNoticeSourceService } from './automatic-notice-source.service';
import { AutomaticNoticeTransport, AutomaticNoticeWorker } from './automatic-notice-worker.service';

const suite = process.env.FC05_TEST_DATABASE_URL ? describe : describe.skip;

suite('FC05 real Prisma/PostgreSQL, no provider network', () => {
  let app: INestApplication;
  let db: PrismaService;
  let fixture: Awaited<ReturnType<typeof createGlobalAdjustmentFixture>>;
  let worker: AutomaticNoticeWorker;
  const phone = '3000000001';
  const groupJid = '120363000000001@g.us';
  const accountHash = sha256('test-only-account');
  const groupHash = sha256(groupJid);
  const accepted = jest.fn<ReturnType<AutomaticNoticeTransport['dispatch']>, Parameters<AutomaticNoticeTransport['dispatch']>>(
    async input => ({ status: 'ACCEPTED', providerMessageHash: sha256(input.key), acceptanceHash: sha256(`accepted:${input.key}`) }),
  );

  beforeAll(async () => {
    const url = new URL(process.env.FC05_TEST_DATABASE_URL!);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== 'localhost'
      || url.port === '55451' || !url.port || url.pathname !== '/fc05_notice_test' || url.username !== 'fc05_test'
      || !/^\/tmp\/fc05-[A-Za-z0-9_.-]+$/.test(url.searchParams.get('host') ?? '') || url.password) {
      throw new Error('Use a new fc05_notice_test database, on a private socket under /tmp/fc05-* with no password.');
    }
    process.env.DATABASE_URL = url.toString();
    const { createTestApp } = await import('../../../tests/helpers/test-app');
    ({ app, prisma: db } = await createTestApp());
    const identity = await db.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    expect(identity[0]?.name).toBe('fc05_notice_test');
    expect(await db.whatsappAutomaticNotice.count()).toBe(0);
    fixture = await createGlobalAdjustmentFixture(db);

    const account = await db.whatsappProviderAccount.create({ data: {
      provider: 'qr_gateway', externalAccountHash: accountHash, businessIdentityHash: sha256('test-only-business'),
      sessionOwnerHash: sha256('test-only-owner'), status: 'VERIFIED_RECEIVE_ONLY', lastVerifiedAt: new Date(),
    } });
    const enabled = { PURCHASE: true, PAYMENT: true, TAKEAWAY_SERVED: true, DELIVERY_KITCHEN_EXIT: true, CASH_CLOSED: true };
    await db.setting.createMany({ data: [
      { key: AUTOMATIC_NOTICE_POLICY_KEY, value: {
        schemaVersion: 1, revision: 1, paused: false, accountId: account.id, enabled, customerMode: 'COMMERCIAL_CONTEXT',
        allowedCustomerIds: [], dailyLimit: 25, perDestinationDailyLimit: 5, remindersEnabled: true,
      } },
      { key: 'whatsapp.channel.v1', value: { schemaVersion: 1, revision: 1, enabled: true, paused: false } },
      { key: 'WHATSAPP_CLOSING_GROUP_SELECTION_V1', value: { schemaVersion: 1, revision: 1,
        groupJid, groupHash, groupLabel: 'Synthetic group', accountHash, selectedAt: new Date().toISOString() } },
    ] });
    const transport: AutomaticNoticeTransport = {
      deployment: async () => ({ mode: 'operational', deploymentId: sha256('test-deployment'),
        activeEpoch: 1, verifiedAccountId: account.id, ready: true }),
      dispatch: accepted,
      readDeliveryReceipt: async () => null,
    };
    worker = new AutomaticNoticeWorker(db, app.get(AutomaticNoticeService), app.get(AutomaticNoticeSourceService), transport);
  });

  afterAll(async () => { await closeTestApp(app); });

  it('commits all five captures, deduplicates SERVIDA and leaves subsequent IN_TRANSIT as logistics only', async () => {
    const orders = app.get(OrdersService);
    const takeaway = await orders.create({ type: 'TAKEAWAY', customerPhone: phone, items: fixture.items }, fixture.actor);
    await orders.transitionKitchen(takeaway.id, { action: 'MARK_SERVED', expectedRevision: takeaway.revision }, fixture.actor);
    const checkout = await orders.checkout(takeaway.id, { payments: [{ paymentMethodId: fixture.payment.id, amount: 35_000 }] }, fixture.actor.sub);

    const delivery = await db.orderTicket.create({ data: { number: `FC05-${randomUUID()}`, type: 'DELIVERY',
      createdById: fixture.actor.sub, cashSessionId: fixture.cashSession.id, customerPhone: phone,
      deliveryWorkflowStatus: 'PENDING_ASSIGNMENT' } });
    const serve = () => orders.transitionKitchen(delivery.id, { action: 'MARK_SERVED', expectedRevision: delivery.revision }, fixture.actor);
    await Promise.all([serve(), serve()]);
    const served = await db.orderTicket.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(served).toMatchObject({ status: 'SERVED', assignedRiderId: null, deliveryWorkflowStatus: 'PENDING_ASSIGNMENT', deliveryDispatchedAt: null });
    expect(await db.whatsappConversation.count()).toBe(0);
    expect(await db.customerConsent.count()).toBe(0);
    const noPhone = await db.orderTicket.create({ data: { number: `FC05-${randomUUID()}`, type: 'TAKEAWAY',
      createdById: fixture.actor.sub, cashSessionId: fixture.cashSession.id } });
    await orders.transitionKitchen(noPhone.id, { action: 'MARK_SERVED', expectedRevision: noPhone.revision }, fixture.actor);
    expect(await db.whatsappAutomaticNotice.findFirstOrThrow({ where: { sourceId: noPhone.id } }))
      .toMatchObject({ status: 'SUPPRESSED', reason: 'CUSTOMER_PHONE_REQUIRED' });
    expect(await db.whatsappAutomaticNoticeTransition.count({ where: {
      noticeKey: 'fc05:TAKEAWAY_SERVED:' + noPhone.id, status: 'SUPPRESSED',
    } })).toBe(1);
    await db.orderTicket.update({ where: { id: noPhone.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    const capture = await db.whatsappAutomaticNotice.findFirstOrThrow({ where: { sourceId: delivery.id } });
    expect(capture).toMatchObject({ event: 'DELIVERY_KITCHEN_EXIT', sourceVersion: served.revision, status: 'PENDING' });
    expect(accepted).not.toHaveBeenCalled();
    await Promise.all([worker.drain(), worker.drain()]);
    expect(accepted.mock.calls.filter(([input]) => input.key === capture.key)).toHaveLength(1);
    expect(accepted.mock.calls.find(([input]) => input.key === capture.key)?.[0].body).toContain('Tu pedido va en camino');

    const rider = await createGlobalAdjustmentActor(db, 'delivery');
    await orders.assignDeliveryRider(delivery.id, { riderId: rider.sub }, fixture.actor);
    await orders.updateDeliveryWorkflow(delivery.id, { workflowStatus: 'IN_TRANSIT' }, fixture.actor);
    await worker.drain();
    expect(await db.whatsappAutomaticNotice.count({ where: { sourceId: delivery.id } })).toBe(1);
    expect(accepted.mock.calls.filter(([input]) => input.key === capture.key)).toHaveLength(1);
    expect(await db.notificationIntent.count({ where: { aggregateId: delivery.id, eventType: 'IN_TRANSIT' } })).toBe(0);

    // Close with the synthetic delivery no longer open. The real checkout and close
    // paths above/below remain the authorities for sale and closure evidence.
    await db.orderTicket.update({ where: { id: delivery.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    const close = await app.get(CashRegisterService).close({ actualAmount: 135_000 }, fixture.actor.sub);
    expect(close).toMatchObject({ status: 'CLOSED', notifications: { whatsapp: { status: 'PENDING' } } });
    await worker.drain();
    const rows = await db.whatsappAutomaticNotice.findMany({ where: { sourceId: { not: noPhone.id } } });
    const customerSends = accepted.mock.calls.map(([input]) => input).filter(input => input.target.kind === 'CUSTOMER');
    expect(customerSends).toHaveLength(4);
    expect(customerSends.every(input => input.target.kind === 'CUSTOMER' && input.target.phone === '57' + phone)).toBe(true);
    expect(customerSends.find(input => input.key.startsWith('fc05:PURCHASE:'))?.document?.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(customerSends.find(input => input.key.startsWith('fc05:PAYMENT:'))).toMatchObject({ document: null, body: expect.stringContaining('recibimos el pago') });
    expect(customerSends.find(input => input.key.startsWith('fc05:TAKEAWAY_SERVED:'))?.body).toContain('listo para recoger');
    expect(rows.map(row => row.event).sort()).toEqual(['CASH_CLOSED', 'DELIVERY_KITCHEN_EXIT', 'PAYMENT', 'PURCHASE', 'TAKEAWAY_SERVED']);
    expect(rows.every(row => row.status === 'ACCEPTED' && !row.deliveredAt)).toBe(true);
    expect(rows.filter(row => row.sourceId === checkout.sale.id)).toHaveLength(2);
    expect(await db.sofiaCommand.count({ where: { commandType: 'WHATSAPP_SEND_TRANSACTIONAL' } })).toBe(0);
  });
});
