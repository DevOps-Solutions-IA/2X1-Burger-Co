/* eslint-disable security/detect-non-literal-fs-filename -- Private test-only fixtures. */
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AutomaticNoticeAuthority, automaticDeploymentIdentity, automaticJournalIdentity } from './automatic-notice-authority.service';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import type { QrSessionLease, QrSessionOwnershipCoordinator } from '../../sofia/whatsapp/qr-gateway/qr-session-ownership.coordinator';
import { ConfigService } from '@nestjs/config';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaService } from '../../../prisma/prisma.service';
import { createGlobalAdjustmentActor, createGlobalAdjustmentFixture } from '../../../tests/helpers/global-adjustment.fixture';
import { closeTestApp } from '../../../tests/helpers/test-app';
import { resolveCrmHashSecrets } from '../../sofia/crm/crm-hash-secrets';
import { CashRegisterService } from '../../cash-register/cash-register.service';
import { OrdersService } from '../../orders/orders.service';
import { AUTOMATIC_NOTICE_POLICY_KEY, NOTICE_CONTRACT, authorizationBytes, sha256, type AutomaticGrant } from './automatic-notice.contract';
import { AutomaticNoticeService } from './automatic-notice.service';
import { AutomaticNoticeSourceService } from './automatic-notice-source.service';
import { AutomaticNoticeTransport, AutomaticNoticeWorker } from './automatic-notice-worker.service';

const suite = process.env.FC05_TEST_DATABASE_URL ? describe : describe.skip;

suite('FC05 real PostgreSQL, actual QR adapter, real external journal, test socket only', () => {
  let app: INestApplication;
  let db: PrismaService;
  let fixture: Awaited<ReturnType<typeof createGlobalAdjustmentFixture>>;
  let worker: AutomaticNoticeWorker;
  const phone = '3000000001';
  const groupJid = '120363000000001@g.us';
  const providerAccount = '573000000009';
  const businessIdentity = '573000000009@lid';
  const sessionName = 'fc05-test-session';
  const accountHash = sha256(providerAccount);
  const groupHash = sha256(groupJid);
  let base: string;
  let journal: string;
  const accepted = jest.fn(async (jid: string, content: { text?: string; caption?: string; document?: Buffer }, options: { messageId: string }) =>
    ({ key: { id: options.messageId, remoteJid: jid, fromMe: true } }));
  const socket = { user: { id: providerAccount + '@s.whatsapp.net', phoneNumber: providerAccount + '@s.whatsapp.net', lid: businessIdentity },
    sendMessage: accepted, groupFetchAllParticipating: async () => ({ group: { id: groupJid, subject: 'Synthetic group' } }),
    ev: { removeAllListeners: jest.fn() }, end: jest.fn() };
  let gateway: { configService: ConfigService; ownership: QrSessionOwnershipCoordinator; activeLease: QrSessionLease;
    real: { socket: typeof socket; connectionStatus: string; verifiedBinding: { providerAccountId: string; businessIdentity: string; sessionOwner: string } };
    onRealMessageUpdates(updates: unknown[], socket: unknown, token: number): Promise<void>;
    onAutomaticGroupReceipts(updates: unknown[], socket: unknown, token: number): Promise<void> };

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

    const operational = process.env.FC05_TEST_OPERATIONAL_MODE === '1';
    const customer = operational ? null : await db.customer.create({ data: { identities: { create: {
      type: 'PHONE', valueHash: createHmac('sha256', resolveCrmHashSecrets(app.get(ConfigService))[0])
        .update(`PHONE:${phone}`).digest('hex'), valueMasked: '***0001',
    } }, consents: { create: {
      purpose: 'SERVICE', channel: 'WHATSAPP', status: 'GRANTED', source: 'TEST_ONLY', version: 1,
      evidenceHash: sha256('test-only-consent'), grantedAt: new Date(),
    } } } });
    const account = await db.whatsappProviderAccount.create({ data: {
      provider: 'qr_gateway', externalAccountHash: accountHash, businessIdentityHash: sha256(businessIdentity),
      sessionOwnerHash: sha256(sessionName), status: 'VERIFIED_RECEIVE_ONLY', lastVerifiedAt: new Date(),
    } });
    const enabled = { PURCHASE: true, PAYMENT: true, TAKEAWAY_SERVED: true, DELIVERY_KITCHEN_EXIT: true, CASH_CLOSED: true };
    await db.setting.createMany({ data: [
      { key: AUTOMATIC_NOTICE_POLICY_KEY, value: {
        schemaVersion: 1, revision: 1, paused: false, accountId: account.id, enabled, customerMode: operational ? 'COMMERCIAL_CONTEXT' : 'ALLOWLIST',
        allowedCustomerIds: customer ? [customer.id] : [], dailyLimit: 25, perDestinationDailyLimit: 5, remindersEnabled: true,
      } },
      { key: 'whatsapp.channel.v1', value: { schemaVersion: 1, revision: 1, enabled: true, paused: false } },
      { key: 'WHATSAPP_CLOSING_GROUP_SELECTION_V1', value: { schemaVersion: 1, revision: 1,
        groupJid, groupHash, groupLabel: 'Synthetic group', accountHash, selectedAt: new Date().toISOString() } },
    ] });
    base = fs.mkdtempSync(join(tmpdir(), 'fc05-live-adapter-')); fs.chmodSync(base, 0o700);
    journal = join(base, 'journal'); fs.mkdirSync(journal, { mode: 0o700 });
    const releaseSha = 'a'.repeat(40), releaseDigest = 'sha256:' + 'b'.repeat(64);
    const journalHash = automaticJournalIdentity(journal), deploymentId = automaticDeploymentIdentity(releaseSha, releaseDigest, journalHash);
    const keys = generateKeyPairSync('ed25519');
    const claims: AutomaticGrant = {
      contract: NOTICE_CONTRACT, deploymentId, authorizationId: 'test-authorization', epoch: 1,
      accountId: account.id, accountHash, allowedServices: enabled, allowVerifiedConsentMode: false, allowedCustomerIds: customer ? [customer.id] : [], allowedRecipientHashes: [sha256('57' + phone)], allowReminders: true,
      maxDaily: 25, maxPerDestinationDaily: 5, cashGroupHashes: [groupHash],
      validFrom: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const paths = { public: join(base, 'public.pem'), grant: join(base, 'grant.json'), epoch: join(base, 'epoch.json') };
    fs.writeFileSync(paths.public, keys.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(paths.grant, JSON.stringify({ claims, signature: sign(null, authorizationBytes(claims), keys.privateKey).toString('base64url') }), { mode: 0o600 });
    fs.writeFileSync(paths.epoch, JSON.stringify({ deploymentId, activeEpoch: 1 }), { mode: 0o600 });
    if (operational) for (const path of Object.values(paths)) fs.unlinkSync(path);
    const config = app.get(ConfigService);
    const values: Record<string, unknown> = { NODE_ENV: 'production', FC05_AUTOMATIC_TRANSPORT_ENABLED: true, FC05_AUTOMATIC_OPERATIONAL_ENABLED: operational,
      FC05_AUTOMATIC_DEPLOYMENT_ID: deploymentId, FC05_AUTOMATIC_OWNER_PUBLIC_KEY_FILE: paths.public,
      FC05_AUTOMATIC_OWNER_KEY_SHA256: sha256(keys.publicKey.export({ type: 'spki', format: 'der' })),
      FC05_AUTOMATIC_GRANT_FILE: paths.grant, FC05_AUTOMATIC_EPOCH_FILE: paths.epoch,
      FC05_AUTOMATIC_JOURNAL_ROOT: journal, FC05_AUTOMATIC_JOURNAL_IDENTITY_SHA256: journalHash,
      RELEASE_COMMIT_SHA: releaseSha, RELEASE_IMAGE_DIGEST: releaseDigest,
      WHATSAPP_QR_ENABLED: true, WHATSAPP_QR_ALLOW_RECEIVE: true, WHATSAPP_QR_SANDBOX_ONLY: false,
      WHATSAPP_MODE: 'receive_only', WHATSAPP_PROVIDER: 'qr_gateway', WHATSAPP_QR_ALLOW_REAL_SEND: false,
      WHATSAPP_EXPECTED_ACCOUNT_ID: providerAccount, WHATSAPP_EXPECTED_BUSINESS_IDENTITY: businessIdentity,
      WHATSAPP_EXPECTED_SESSION_OWNER: sessionName, WHATSAPP_QR_SESSION_NAME: sessionName };
    const testConfig = { get: (key: string) => key in values ? values[key] : config.get(key) } as ConfigService;
    // Only these two test objects receive synthetic deployment settings. The app
    // remains in test mode and never opens a real provider socket.
    Object.assign(app.get(AutomaticNoticeAuthority), { config: testConfig });
    gateway = app.get(SofiaWhatsappQrGatewayService) as unknown as typeof gateway;
    gateway.configService = testConfig;
    gateway.activeLease = await gateway.ownership.acquire(sessionName);
    Object.assign(gateway.real, { socket, connectionStatus: 'CONNECTED',
      verifiedBinding: { providerAccountId: providerAccount, businessIdentity, sessionOwner: sessionName } });
    const transport = app.get(AutomaticNoticeTransport);
    expect((await transport.deployment())?.ready).toBe(true);
    worker = new AutomaticNoticeWorker(db, app.get(AutomaticNoticeService), app.get(AutomaticNoticeSourceService), transport);
  });

  afterAll(async () => { await closeTestApp(app); if (base) fs.rmSync(base, { recursive: true, force: true }); });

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
    if (process.env.FC05_TEST_OPERATIONAL_MODE === '1') expect(await db.customerConsent.count()).toBe(0);
    const capture = await db.whatsappAutomaticNotice.findFirstOrThrow({ where: { sourceId: delivery.id } });
    expect(capture).toMatchObject({ event: 'DELIVERY_KITCHEN_EXIT', sourceVersion: served.revision, status: 'PENDING' });
    expect(accepted).not.toHaveBeenCalled();
    await Promise.all([worker.drain(), worker.drain()]);
    expect(accepted.mock.calls.filter(([, content]) => content.text?.includes('Tu pedido va en camino'))).toHaveLength(1);

    const rider = await createGlobalAdjustmentActor(db, 'delivery');
    await orders.assignDeliveryRider(delivery.id, { riderId: rider.sub }, fixture.actor);
    await orders.updateDeliveryWorkflow(delivery.id, { workflowStatus: 'IN_TRANSIT' }, fixture.actor);
    await worker.drain();
    expect(await db.whatsappAutomaticNotice.count({ where: { sourceId: delivery.id } })).toBe(1);
    expect(accepted.mock.calls.filter(([, content]) => content.text?.includes('Tu pedido va en camino'))).toHaveLength(1);
    expect(await db.notificationIntent.count({ where: { aggregateId: delivery.id, eventType: 'IN_TRANSIT' } })).toBe(0);

    // Close with the synthetic delivery no longer open. The real checkout and close
    // paths above/below remain the authorities for sale and closure evidence.
    await db.orderTicket.update({ where: { id: delivery.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    const close = await app.get(CashRegisterService).close({ actualAmount: 135_000 }, fixture.actor.sub);
    expect(close).toMatchObject({ status: 'CLOSED', notifications: { whatsapp: { status: 'PENDING' } } });
    await worker.drain();
    const rows = await db.whatsappAutomaticNotice.findMany();
    expect(rows.map(row => row.event).sort()).toEqual(['CASH_CLOSED', 'DELIVERY_KITCHEN_EXIT', 'PAYMENT', 'PURCHASE', 'TAKEAWAY_SERVED']);
    expect(rows.every(row => row.status === 'ACCEPTED' && !row.deliveredAt)).toBe(true);
    if (process.env.FC05_TEST_OPERATIONAL_MODE === '1') expect(rows.every(row => row.authorizationId?.startsWith('operational-'))).toBe(true);
    expect(rows.filter(row => row.sourceId === checkout.sale.id)).toHaveLength(2);
    expect(await db.sofiaCommand.count({ where: { commandType: 'WHATSAPP_SEND_TRANSACTIONAL' } })).toBe(0);
    expect(accepted).toHaveBeenCalledTimes(5);
    expect(accepted.mock.calls.filter(([jid]) => jid === groupJid)).toHaveLength(1);
    expect(accepted.mock.calls.filter(([jid]) => jid === '57' + phone + '@s.whatsapp.net')).toHaveLength(4);
    expect(accepted.mock.calls.filter(([, content]) => content.document?.subarray(0,5).toString() === '%PDF-')).toHaveLength(2);
    expect(fs.readdirSync(journal).filter(n => n.startsWith('k-'))).toHaveLength(5);
    expect(fs.readdirSync(journal).filter(n => n.startsWith('a-'))).toHaveLength(5);
    for (const [jid, , options] of accepted.mock.calls) {
      if (jid === groupJid) await gateway.onAutomaticGroupReceipts([{ key: { id: options.messageId, remoteJid: jid, fromMe: true },
        receipt: { userJid: '573000000008@s.whatsapp.net', receiptTimestamp: Math.floor(Date.now()/1000) } }], socket, gateway.activeLease.fencingToken);
      else await gateway.onRealMessageUpdates([{ key: { id: options.messageId, remoteJid: jid, fromMe: true }, update: { status: 3 } }], socket, gateway.activeLease.fencingToken);
    }
    // Make the receipt polling tick due in this isolated database only.
    await db.whatsappAutomaticNotice.updateMany({ where: { status: 'ACCEPTED' }, data: { nextCheckAt: new Date() } });
    await worker.drain();
    expect(await db.whatsappAutomaticNotice.count({ where: { status: 'DELIVERED', receiptHash: { not: null } } })).toBe(5);
    expect(accepted).toHaveBeenCalledTimes(5);
  });
});
