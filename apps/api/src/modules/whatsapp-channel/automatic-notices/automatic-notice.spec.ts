import { ConfigService } from '@nestjs/config';
import { generateKeyPairSync, createHmac, sign } from 'node:crypto';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { WhatsappAutomaticNotice } from '@prisma/client';
import type { WhatsappTransactionalDocumentService } from '../transactional-documents/whatsapp-transactional-document.service';
import type { WhatsappCashCloseSourceService } from '../transactional-documents/whatsapp-cash-close-source.service';
import type { WhatsappClosingGroupService } from '../whatsapp-closing-group.service';
import { AUTOMATIC_NOTICE_POLICY_KEY, NOTICE_CONTRACT, authorizationBytes, sha256, verifyAutomaticGrant,
  type AutomaticGrant, type AutomaticPolicy } from './automatic-notice.contract';
import { AutomaticNoticeService, noticeKey } from './automatic-notice.service';
import { AutomaticNoticeSourceService } from './automatic-notice-source.service';
import { AutomaticNoticeTransport, AutomaticNoticeWorker } from './automatic-notice-worker.service';

const phone = '3000000001';
const accountHash = sha256('test account');
const groupHash = sha256('test group');
const keys = generateKeyPairSync('ed25519');
const baseTime = new Date('2026-12-07T15:00:00.000Z');
const document = Buffer.from('%PDF-1.4 synthetic document');
const authorization = (claims: AutomaticGrant) => ({
  claims, signature: sign(null, authorizationBytes(claims), keys.privateKey).toString('base64url'),
});

function harness() {
  const policy: AutomaticPolicy = {
    schemaVersion: 1, revision: 1, accountId: 'account-test', paused: false, customerMode: 'ALLOWLIST',
    allowedCustomerIds: ['customer-test'], dailyLimit: 10, perDestinationDailyLimit: 5, remindersEnabled: true,
    enabled: { PURCHASE: true, PAYMENT: true, TAKEAWAY_SERVED: true, DELIVERY_KITCHEN_EXIT: true, CASH_CLOSED: true },
  };
  const claims: AutomaticGrant = {
    contract: NOTICE_CONTRACT, authorizationId: 'grant-test', deploymentId: 'deployment-test', epoch: 7,
    accountId: policy.accountId, accountHash, allowedServices: { ...policy.enabled }, allowVerifiedConsentMode: false, allowedCustomerIds: ['customer-test'], allowedRecipientHashes: [sha256(phone)],
    maxDaily: 20, maxPerDestinationDaily: 5, cashGroupHashes: [groupHash], allowReminders: true,
    validFrom: new Date(baseTime.getTime() - 60_000).toISOString(),
    expiresAt: new Date(baseTime.getTime() + 60 * 60_000).toISOString(),
  };
  const trust = { key: keys.publicKey, deploymentId: claims.deploymentId, activeEpoch: claims.epoch };
  const now = () => new Date();
  const order = { id: 'order-test', type: 'DELIVERY', status: 'SERVED', revision: 4,
    servedAt: now(), kitchenPendingSince: null, assignedRiderId: null, deliveryWorkflowStatus: 'PENDING_ASSIGNMENT',
    customerPhone: phone, orderCheckout: null };
  const pastOrders = new Map<string, typeof order>();
  const saleDestination: { customerPhone: string | null; orderTicket: { customerPhone: string | null } | null } = {
    customerPhone: phone, orderTicket: null,
  };
  const rows = new Map<string, WhatsappAutomaticNotice>();
  const transitions: string[] = [];
  const consent = { status: 'GRANTED', version: 1, grantedAt: new Date(baseTime.getTime() - 120_000),
    revokedAt: null, evidenceHash: sha256('synthetic consent') };
  const account = { id: policy.accountId, externalAccountHash: accountHash, status: 'VERIFIED_RECEIVE_ONLY', provider: 'qr_gateway',
    lastVerifiedAt: now(), configurationVersion: 1 };
  const identity = { id: 'identity-test', customerId: 'customer-test',
    valueHash: createHmac('sha256', 'crm-test-only-identity-hash-secret').update(`PHONE:${phone}`).digest('hex'),
    customer: { status: 'ACTIVE' } };
  const accountSelect = { revision: 2, accountHash, groupHash };
  const raw = jest.fn().mockResolvedValue([]);
  const accountQuery = jest.fn().mockResolvedValue(account);
  const historical = jest.fn().mockResolvedValue(null);
  const conversation = { id:'conversation-test', phone, provider:'qr_gateway', customerId:null as string|null,
    handoffVersion:0, outboundMessages:[], messages:[{provider:'qr_gateway',providerMessageId:'received-test'}] };
  const inbound = jest.fn(async () => [{account:{id:account.id,provider:account.provider,status:account.status}}]);
  const memory = jest.fn<Promise<{id:string}|null>, []>().mockResolvedValue(null);
  const tx = {
    whatsappConversation: { findMany: jest.fn(async () => [conversation]) },
    whatsappInboundEvent: { findMany: inbound },
    sofiaCustomerMemory: { findFirst: memory },
    $queryRaw: raw, $executeRaw: raw,
    setting: { findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ({
      isPublic: false, value: where.key === AUTOMATIC_NOTICE_POLICY_KEY ? structuredClone(policy) :
        { schemaVersion: 1, revision: 1, enabled: true, paused: false },
    })) },
    whatsappProviderAccount: { findUnique: accountQuery },
    orderTicket: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
      where.id === order.id ? { ...order } : pastOrders.get(where.id) ?? null) },
    customerIdentity: { findMany: jest.fn(async ({ where }: { where: { valueHash: { in: string[] } } }) =>
      where.valueHash.in.includes(identity.valueHash) ? [identity] : []) },
    customerConsent: { findFirst: jest.fn(async () => ({ ...consent })) },
    notificationIntent: { findFirst: historical },
    auditLog: { findMany: jest.fn(async ({ where }: { where: { entityId: string } }) =>
      [{ id: `audit-${where.entityId}` }]) },
    sale: { findUnique: jest.fn(async () => ({ soldAt: order.servedAt, ...saleDestination })),
      findUniqueOrThrow: jest.fn(async () => ({ soldAt: order.servedAt, orderTicketId: null })) },
    whatsappAutomaticNoticeTransition: { create: jest.fn(async ({ data }: { data: { status: string } }) => { transitions.push(data.status); }) },
    whatsappAutomaticNotice: {
      count: jest.fn(async ({ where }: { where: Partial<WhatsappAutomaticNotice> }) =>
        [...rows.values()].filter(row => Object.entries(where).every(([field, value]) =>
          row[field as keyof WhatsappAutomaticNotice] === value)).length),
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { key: string } }) => rows.get(where.key)),
      findMany: jest.fn(async ({ where }: { where: { OR?: unknown; sourceId?: string } }) =>
        [...rows.values()].filter(row => where.OR
          ? (['PENDING', 'ACCEPTED'].includes(row.status) && row.nextCheckAt <= now()) ||
            (row.status === 'IN_FLIGHT' && row.leaseUntil && row.leaseUntil <= now())
          : row.sourceId === where.sourceId && ['TAKEAWAY_SERVED', 'DELIVERY_KITCHEN_EXIT'].includes(row.event))
          .map(row => ({ ...row }))),
      createMany: jest.fn(async ({ data }: { data: WhatsappAutomaticNotice }) => {
        if (rows.has(data.key)) return { count: 0 };
        rows.set(data.key, Object.assign({ attemptId: null, acceptedAt: null, leaseUntil: null }, data));
        return { count: 1 };
      }),
      updateMany: jest.fn(async ({ where, data }: { where: Partial<WhatsappAutomaticNotice>; data: Partial<WhatsappAutomaticNotice> }) => {
        const prior = rows.get(where.key!);
        if (!prior || prior.status !== where.status || ('attemptId' in where && prior.attemptId !== where.attemptId)
          || ('nextCheckAt' in where && prior.nextCheckAt !== where.nextCheckAt)) return { count: 0 };
        rows.set(prior.key, { ...prior, ...data });
        return { count: 1 };
      }),
    },
  };
  const prisma = { ...tx, $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService;
  const docs = { describeSale: jest.fn(async () => ({
    documentSource: { kind: 'SALE', id: 'sale-test', version: 1 }, documentBindingHash: sha256('paid sale'),
  })), lockCanonicalSource: jest.fn(), renderCanonicalDocument: jest.fn(async () => ({
    bytes: document, sha256: sha256(document), fileName: 'purchase.pdf',
  })) } as unknown as WhatsappTransactionalDocumentService;
  const closures = { describe: jest.fn(async () => ({ closedAt: order.servedAt.toISOString(),
    cashSessionId: 'close-test', snapshotId: 'cash-close-close-test', snapshotHash: sha256('snapshot') })),
    assertCurrent: jest.fn(), render: jest.fn(async () => ({
      bytes: document, sha256: sha256(document), fileName: 'closure.pdf',
    })) } as unknown as WhatsappCashCloseSourceService;
  const group = { selectionForCashClose: jest.fn(async () => ({ ...accountSelect })) } as unknown as WhatsappClosingGroupService;
  const sources = new AutomaticNoticeSourceService(new ConfigService({}), docs, closures, group);
  const notices = new AutomaticNoticeService(prisma, sources);
  let ready = true;
  const sent = jest.fn<ReturnType<AutomaticNoticeTransport['dispatch']>, Parameters<AutomaticNoticeTransport['dispatch']>>(
    async input => ({ status: 'ACCEPTED', providerMessageHash: sha256(input.key), acceptanceHash: sha256(`accepted:${input.key}`) }),
  );
  const receipt = jest.fn<ReturnType<AutomaticNoticeTransport['readDeliveryReceipt']>, Parameters<AutomaticNoticeTransport['readDeliveryReceipt']>>(
    async () => null,
  );
  const transport: AutomaticNoticeTransport = {
    deployment: async () => ({ ...trust, ready, envelope: authorization(claims) }), dispatch: sent, readDeliveryReceipt: receipt,
  };
  return { pastOrders, policy, claims, trust, rows, order, consent, identity, account, accountSelect, transitions, historical, raw, docs, notices,
    conversation, inbound, memory, tx, saleDestination,
    worker: () => new AutomaticNoticeWorker(prisma, notices, sources, transport),
    operationalWorker: () => new AutomaticNoticeWorker(prisma, notices, sources, {
      dispatch: sent, readDeliveryReceipt: receipt, deployment: async () => ({mode:'operational', deploymentId:sha256('operational test'),activeEpoch:1,verifiedAccountId:account.id,ready}),
    }),
    sent, receipt, offline: () => { ready = false; }, online: () => { ready = true; },
    capture: () => notices.captureServed(prisma, order, 'operator-test'),
    sale: () => notices.captureSale(prisma, 'sale-test', 'operator-test'),
    closure: () => notices.captureClosure(prisma, { id: 'close-test', closedAt: order.servedAt }, 'operator-test'),
  };
}

beforeEach(() => { jest.useFakeTimers({ now: baseTime }); });
afterEach(() => { jest.useRealTimers(); });

test('the five canonical captures send independently, with a single purchase PDF and a distinct confirmation', async () => {
  const h = harness();
  await h.sale();
  await h.capture();
  h.pastOrders.set(h.order.id, { ...h.order });
  h.order.id = 'takeaway-test';
  h.order.type = 'TAKEAWAY';
  await h.capture();
  await h.closure();
  expect(h.sent).not.toHaveBeenCalled();
  await h.worker().drain();
  expect(h.sent.mock.calls.map(([call]) => [call.key.split(':')[1], call.document?.fileName ?? null]).sort()).toEqual([
    ['CASH_CLOSED', 'closure.pdf'], ['DELIVERY_KITCHEN_EXIT', null], ['PAYMENT', null],
    ['PURCHASE', 'purchase.pdf'], ['TAKEAWAY_SERVED', null],
  ]);
  expect([...h.rows.values()].every(row => row.status === 'ACCEPTED' && row.deliveredAt == null)).toBe(true);
});

test('concurrent drain callers share one source-fenced batch and release it on completion', async () => {
  const h = harness();
  h.order.type = 'TAKEAWAY';
  h.saleDestination.orderTicket = { customerPhone: phone };
  await h.capture();
  await h.sale();
  const worker = h.worker();
  const readBatch = h.tx.whatsappAutomaticNotice.findMany;
  const first = worker.drain();
  const joined = worker.drain();
  expect(joined).toBe(first);
  await Promise.all([first, joined]);
  expect(readBatch).toHaveBeenCalledTimes(1);
  expect(h.sent.mock.calls.map(([call]) => call.key.split(':')[1]).sort()).toEqual(['PAYMENT', 'PURCHASE', 'TAKEAWAY_SERVED']);
  expect([...h.rows.values()].map(row => row.status)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);

  await worker.drain();
  expect(readBatch).toHaveBeenCalledTimes(2);
  expect(h.sent).toHaveBeenCalledTimes(3);
});

test('a rejected shared drain does not block the next scheduled batch', async () => {
  const h = harness();
  await h.capture();
  const worker = h.worker();
  const readBatch = h.tx.whatsappAutomaticNotice.findMany;
  readBatch.mockRejectedValueOnce(new Error('isolated database temporarily unavailable'));
  const first = worker.drain();
  expect(worker.drain()).toBe(first);
  await expect(first).rejects.toThrow('isolated database temporarily unavailable');
  expect(h.sent).not.toHaveBeenCalled();

  await worker.drain();
  expect(readBatch).toHaveBeenCalledTimes(2);
  expect(h.sent).toHaveBeenCalledTimes(1);
});

test('delivery SERVIDA can notify without rider or inbound, followed by IN_TRANSIT without duplication', async () => {
  const h = harness();
  await Promise.all([h.capture(), h.capture(), h.capture()]);
  expect(h.rows.size).toBe(1);
  expect(h.order.assignedRiderId).toBeNull();
  expect([...h.rows.values()][0]!.sourceVersion).toBe(4);
  await h.worker().drain();
  h.order.deliveryWorkflowStatus = 'IN_TRANSIT';
  h.order.revision++;
  await h.capture();
  await h.worker().drain();
  expect(h.sent).toHaveBeenCalledTimes(1);
  expect(h.sent.mock.calls[0]![0].body).toContain('Tu pedido va en camino');
  expect(h.rows.size).toBe(1);
});

test('channel down leaves a pending notice which is dispatched by a new worker after reconnect', async () => {
  const h = harness();
  h.offline();
  await h.capture();
  await h.worker().drain();
  expect([...h.rows.values()][0]).toMatchObject({ status: 'PENDING', reason: 'CHANNEL_UNAVAILABLE' });
  expect(h.sent).not.toHaveBeenCalled();
  h.online();
  jest.advanceTimersByTime(2001);
  await h.worker().drain();
  expect(h.sent).toHaveBeenCalledTimes(1);
});

test('concurrent workers acquire one durable attempt and never re-send it', async () => {
  const h = harness();
  await h.capture();
  await Promise.all([h.worker().drain(), h.worker().drain(), h.worker().drain()]);
  expect(h.sent).toHaveBeenCalledTimes(1);
  expect(h.transitions).toEqual(['PENDING', 'IN_FLIGHT', 'ACCEPTED']);
});

test('acceptance changes to delivery only with bound receipt evidence', async () => {
  const h = harness();
  await h.capture();
  await h.worker().drain();
  const row = [...h.rows.values()][0]!;
  expect(row.status).toBe('ACCEPTED');
  jest.advanceTimersByTime(1000);
  h.receipt.mockResolvedValueOnce({ hash: sha256('verified receipt'), deliveredAt: new Date() });
  await h.worker().drain();
  expect(h.receipt).toHaveBeenCalledWith({ accountHash, payloadHash: row.payloadHash, providerMessageHash: row.providerMessageHash });
  expect(h.rows.get(row.key)?.status).toBe('DELIVERED');
  expect(h.sent).toHaveBeenCalledTimes(1);
});

test.each(['CONSENT', 'CUSTOMER', 'GROUP', 'POLICY', 'GRANT', 'ACCOUNT'] as const)(
  '%s change fails closed before the simulated provider', async failure => {
    const h = harness();
    if (failure === 'GROUP') await h.closure();
    else await h.capture();
    if (failure === 'CONSENT') h.consent.status = 'REVOKED';
    if (failure === 'CUSTOMER') h.identity.customerId = 'different-customer';
    if (failure === 'GROUP') h.accountSelect.groupHash = sha256('new group');
    if (failure === 'POLICY') h.policy.paused = true;
    if (failure === 'GRANT') h.trust.activeEpoch++;
    if (failure === 'ACCOUNT') h.account.status = 'DISABLED';
    await h.worker().drain();
    expect([...h.rows.values()][0]!.status).toBe('SUPPRESSED');
    expect(h.sent).not.toHaveBeenCalled();
  },
);

test('missing CRM registration is distinguished from inactive identity and consent', async () => {
  const missing = harness();
  missing.identity.valueHash = '0'.repeat(64);
  expect(await missing.capture()).toMatchObject({status:'SUPPRESSED',reason:'CUSTOMER_IDENTITY_NOT_REGISTERED'});
  const inactive = harness();
  inactive.identity.customer.status = 'INACTIVE';
  expect(await inactive.capture()).toMatchObject({status:'SUPPRESSED',reason:'CUSTOMER_INACTIVE'});
  expect(missing.sent).not.toHaveBeenCalled();
  expect(inactive.sent).not.toHaveBeenCalled();
});

test('normal mode queues payment and a PDF without CRM permission or an inbound chat', async () => {
  const h = harness();
  h.policy.customerMode = 'VERIFIED_CONSENT';
  h.identity.customer.status = 'INACTIVE';
  h.consent.status = 'REVOKED';
  h.memory.mockResolvedValue({ id: 'opt-out' });
  h.tx.whatsappConversation.findMany.mockResolvedValue([]);
  h.inbound.mockResolvedValue([]);
  await h.sale();
  await h.sale();
  await h.operationalWorker().drain();
  expect(h.sent.mock.calls.map(([call]) => [call.key, call.document?.fileName ?? null, call.target])).toEqual([
    ['fc05:PURCHASE:sale-test', 'purchase.pdf', { kind: 'CUSTOMER', phone: '573000000001' }],
    ['fc05:PAYMENT:sale-test', null, { kind: 'CUSTOMER', phone: '573000000001' }],
  ]);
  expect(h.tx.customerConsent.findFirst).not.toHaveBeenCalled();
  expect(h.tx.customerIdentity.findMany).not.toHaveBeenCalled();
  expect(h.tx.whatsappConversation.findMany).not.toHaveBeenCalled();
  expect([...h.rows.values()][0]?.facts).toMatchObject({ destination: { basis: 'ORDER_PHONE', recipientHash: sha256('573000000001') } });
});

test.each(['TAKEAWAY', 'DELIVERY'] as const)('normal mode routes %s to the same chat address regardless of CRM', async type => {
  const h = harness();
  h.policy.customerMode = 'COMMERCIAL_CONTEXT';
  h.order.type = type;
  h.identity.customerId = 'duplicate-crm';
  h.conversation.customerId = 'other-crm';
  expect(await h.capture()).toMatchObject({ status: 'PENDING' });
  await h.operationalWorker().drain();
  expect(h.sent).toHaveBeenCalledTimes(1);
  expect(h.sent.mock.calls[0]?.[0].target).toEqual({ kind: 'CUSTOMER', phone: '573000000001' });
});

test.each(['', '30001', 'abc3000000001'])('normal mode records a missing or invalid order phone (%p) without dispatch', async raw => {
  const h = harness();
  h.policy.customerMode = 'COMMERCIAL_CONTEXT';
  h.order.customerPhone = raw;
  expect(await h.capture()).toMatchObject({ status: 'SUPPRESSED', reason: 'CUSTOMER_PHONE_REQUIRED' });
  await h.operationalWorker().drain();
  expect(h.sent).not.toHaveBeenCalled();
});

test('linked sales use the order phone, never a stale snapshot or CRM fallback', async () => {
  const h = harness();
  h.policy.customerMode = 'COMMERCIAL_CONTEXT';
  h.saleDestination.orderTicket = { customerPhone: '+57 (300) 000-0002' };
  await h.sale();
  await h.operationalWorker().drain();
  expect(h.sent.mock.calls.map(([call]) => call.target)).toEqual([
    { kind: 'CUSTOMER', phone: '573000000002' }, { kind: 'CUSTOMER', phone: '573000000002' },
  ]);

  const missing = harness();
  missing.policy.customerMode = 'COMMERCIAL_CONTEXT';
  missing.saleDestination.orderTicket = { customerPhone: null };
  await missing.sale();
  expect([...missing.rows.values()]).toHaveLength(2);
  for (const row of missing.rows.values()) {
    expect(row).toMatchObject({ status: 'SUPPRESSED', reason: 'CUSTOMER_PHONE_REQUIRED' });
  }
  await missing.operationalWorker().drain();
  expect(missing.sent).not.toHaveBeenCalled();
});

test('normal mode cannot dispatch to a number changed after capture', async () => {
  const h = harness();
  h.policy.customerMode = 'COMMERCIAL_CONTEXT';
  expect(await h.capture()).toMatchObject({ status: 'PENDING' });
  h.order.customerPhone = '3000000002';
  await h.operationalWorker().drain();
  expect(h.sent).not.toHaveBeenCalled();
  expect([...h.rows.values()][0]).toMatchObject({ status: 'SUPPRESSED', reason: 'SOURCE_OR_RECIPIENT_CHANGED' });
});

test('a signed limited grant cannot be repurposed for context mode', async () => {
  const h = harness();
  h.policy.customerMode = 'COMMERCIAL_CONTEXT';
  await h.capture();
  await h.worker().drain();
  expect(h.sent).not.toHaveBeenCalled();
});

test('an unauthorized contact is suppressed at capture and remains suppressed after consent changes', async () => {
  const h = harness();
  h.consent.status = 'REVOKED';
  expect(await h.capture()).toMatchObject({ status: 'SUPPRESSED', reason: 'SERVICE_CONSENT_REQUIRED' });
  h.consent.status = 'GRANTED';
  await h.capture();
  await h.worker().drain();
  expect(h.sent).not.toHaveBeenCalled();
});

test.each(['EXPIRED_PENDING', 'EXPIRED_LEASE', 'PROVIDER_TIMEOUT'] as const)(
  '%s never replays on restart and never permits a reminder', async failure => {
    const h = harness();
    await h.capture();
    const row = [...h.rows.values()][0]!;
    if (failure === 'EXPIRED_PENDING') jest.advanceTimersByTime(16 * 60_000);
    if (failure === 'EXPIRED_LEASE') Object.assign(row, { status: 'IN_FLIGHT', attemptId: 'interrupted',
      leaseUntil: new Date(Date.now() - 1) });
    if (failure === 'PROVIDER_TIMEOUT') h.sent.mockRejectedValueOnce(new Error('timed out'));
    await h.worker().drain();
    await h.worker().drain();
    expect(h.rows.get(row.key)?.status).toBe(failure === 'EXPIRED_PENDING' ? 'EXPIRED' : 'UNKNOWN');
    expect(h.sent).toHaveBeenCalledTimes(failure === 'PROVIDER_TIMEOUT' ? 1 : 0);
    await expect(h.notices.reminder(h.order.id, 'operator-test')).rejects.toThrow('REMINDER_NOT_ELIGIBLE');
  },
);

test('reminder requires cooldown and uses its own permanent key with a one-per-order limit', async () => {
  const h = harness();
  await h.capture();
  await h.worker().drain();
  await expect(h.notices.reminder(h.order.id, 'operator-test')).rejects.toThrow('REMINDER_NOT_ELIGIBLE');
  jest.advanceTimersByTime(5 * 60_000 + 1);
  await h.notices.reminder(h.order.id, 'operator-test');
  await h.notices.reminder(h.order.id, 'operator-test');
  await h.worker().drain();
  expect(h.sent.mock.calls.map(([call]) => call.key)).toEqual([
    noticeKey('DELIVERY_KITCHEN_EXIT', h.order.id), noticeKey('DELIVERY_REMINDER', h.order.id),
  ]);
});

test('historical intents and arbitrary event names cannot dispatch', async () => {
  const h = harness();
  h.historical.mockResolvedValueOnce({ id: 'historical' });
  expect(await h.capture()).toMatchObject({ status: 'SUPPRESSED', reason: 'HISTORICAL_NOTICE_EXISTS' });
  h.order.id = 'another-order';
  await h.capture();
  h.rows.get(noticeKey('DELIVERY_KITCHEN_EXIT', h.order.id))!.event = 'SOFIA_SEND_MESSAGE';
  await h.worker().drain();
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.rows.get(noticeKey('DELIVERY_KITCHEN_EXIT', h.order.id))?.status).toBe('ERROR');
});

test('signed deployment contract rejects other profiles, modified ceilings, stale epochs and events before authority', () => {
  const h = harness();
  const expected = { policy: h.policy, accountHash, occurredAt: baseTime };
  const signed = authorization(h.claims);
  expect(verifyAutomaticGrant(signed, h.trust, expected)).toEqual(h.claims);
  expect(verifyAutomaticGrant({ ...signed, claims: { ...h.claims, contract: 'WHATSAPP_TRANSACTIONAL_V4' } }, h.trust, expected)).toBeNull();
  expect(verifyAutomaticGrant({ ...signed, claims: { ...h.claims, maxDaily: 2000 } }, h.trust, expected)).toBeNull();
  expect(verifyAutomaticGrant(signed, { ...h.trust, activeEpoch: h.claims.epoch + 1 }, expected)).toBeNull();
  expect(verifyAutomaticGrant(signed, h.trust, { ...expected, occurredAt: new Date(0) })).toBeNull();
  expect(verifyAutomaticGrant(signed, h.trust, { ...expected, groupHash: sha256('unapproved group') })).toBeNull();
});

test('a notice consumes quota when claimed even if the provider result is unknown', async () => {
  const h = harness();
  h.policy.perDestinationDailyLimit = 1;
  h.pastOrders.set(h.order.id, { ...h.order });
  await h.capture();
  h.sent.mockResolvedValueOnce({ status: 'UNKNOWN' });
  await h.worker().drain();
  h.order.id = 'second-order';
  await h.capture();
  await h.worker().drain();
  expect(h.rows.get(noticeKey('DELIVERY_KITCHEN_EXIT', h.order.id))).toMatchObject({
    status: 'SUPPRESSED', reason: 'DAILY_QUOTA_EXHAUSTED',
  });
  expect(h.sent).toHaveBeenCalledTimes(1);
});

test('capture failures are contained by a transaction savepoint and do not reach transport', async () => {
  const h = harness();
  h.historical.mockRejectedValueOnce(new Error('repository unavailable'));
  const result = await h.capture();
  expect(result).toMatchObject({ status: 'ERROR', reason: 'NOTICE_CAPTURE_FAILED' });
  expect(h.raw.mock.calls.flat(2)).toContain('ROLLBACK TO SAVEPOINT fc05_notice_capture');
  expect(h.rows.size).toBe(0);
  expect(h.sent).not.toHaveBeenCalled();
});
