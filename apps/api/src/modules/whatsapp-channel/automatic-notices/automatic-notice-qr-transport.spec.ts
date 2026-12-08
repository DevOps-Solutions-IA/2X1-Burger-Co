/* eslint-disable security/detect-non-literal-fs-filename -- Ephemeral test-only fixtures. */
import type { ConfigService } from '@nestjs/config';
import type { ModuleRef } from '@nestjs/core';
import type { Prisma, WhatsappAutomaticNotice } from '@prisma/client';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { AuditService } from '../../audit/audit.service';
import type { WhatsappInboundConsumer } from '../whatsapp-inbound-consumer';
import type { SofiaWhatsappQrGatewayProvider } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.provider';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { deterministicNotificationHash } from '../../notifications/domain';
import { generateKeyPairSync, sign } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AutomaticNoticeAuthority, automaticDeploymentIdentity, automaticJournalIdentity } from './automatic-notice-authority.service';
import { AutomaticNoticeQrTransport } from './automatic-notice-qr-transport.service';
import { NOTICE_CONTRACT, authorizationBytes, sha256, resolveAutomaticAuthorization, type AutomaticGrant, type AutomaticPolicy, type NoticeFacts } from './automatic-notice.contract';
import type { AutomaticNoticeTransport } from './automatic-notice-worker.service';

describe('FC05 canonical QR transport, external journal and receipt (no provider network)', () => {
  let base: string;
  beforeEach(() => { base = fs.mkdtempSync(join(tmpdir(), 'fc05-qr-transport-')); fs.chmodSync(base, 0o700); });
  afterEach(() => { jest.restoreAllMocks(); fs.rmSync(base, { recursive: true, force: true }); });

  function harness(group = false) {
    const journal = join(base, 'journal'); fs.mkdirSync(journal, { mode: 0o700 });
    const paths = { public: join(base, 'owner-public.pem'), grant: join(base, 'grant.json'), epoch: join(base, 'epoch.json') };
    const keys = generateKeyPairSync('ed25519');
    fs.writeFileSync(paths.public, keys.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const binding = { providerAccountId: '573000000001', businessIdentity: 'test-business', sessionOwner: 'test-session' };
    const accountHash = sha256(binding.providerAccountId);
    const groupJid = '120363000000001@g.us', groupHash = sha256(groupJid);
    const account = { id: 'test-account', provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY', configurationVersion: 1,
      externalAccountHash: accountHash, businessIdentityHash: sha256(binding.businessIdentity), sessionOwnerHash: sha256(binding.sessionOwner) };
    const enabled = { PURCHASE: true, PAYMENT: true, TAKEAWAY_SERVED: true, DELIVERY_KITCHEN_EXIT: true, CASH_CLOSED: true };
    const policy: AutomaticPolicy = { schemaVersion: 1, revision: 1, paused: false, enabled, accountId: account.id,
      customerMode: 'ALLOWLIST', allowedCustomerIds: ['customer-test'], dailyLimit: 5, perDestinationDailyLimit: 2, remindersEnabled: true };
    const releaseSha = 'a'.repeat(40), releaseDigest = 'sha256:' + 'b'.repeat(64);
    const journalHash = automaticJournalIdentity(journal);
    const deploymentId = automaticDeploymentIdentity(releaseSha, releaseDigest, journalHash);
    const grant: AutomaticGrant = { contract: NOTICE_CONTRACT, deploymentId, epoch: 1, authorizationId: 'test-authority', accountId: account.id,
      accountHash, allowedServices: enabled, allowVerifiedConsentMode: false, allowedCustomerIds: ['customer-test'], allowedRecipientHashes: [sha256('573000000001')], maxDaily: 5, maxPerDestinationDaily: 2, allowReminders: true,
      cashGroupHashes: [groupHash], validFrom: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const writeGrant = () => fs.writeFileSync(paths.grant, JSON.stringify({ claims: grant,
      signature: sign(null, authorizationBytes(grant), keys.privateKey).toString('base64url') }), { mode: 0o600 });
    const writeEpoch = (activeEpoch: number) => fs.writeFileSync(paths.epoch, JSON.stringify({ deploymentId, activeEpoch }), { mode: 0o600 });
    writeGrant(); writeEpoch(1);
    const config: Record<string, unknown> = { NODE_ENV: 'production', FC05_AUTOMATIC_TRANSPORT_ENABLED: true,
      FC05_AUTOMATIC_DEPLOYMENT_ID: deploymentId, FC05_AUTOMATIC_JOURNAL_ROOT: journal, FC05_AUTOMATIC_JOURNAL_IDENTITY_SHA256: journalHash,
      FC05_AUTOMATIC_OWNER_PUBLIC_KEY_FILE: paths.public, FC05_AUTOMATIC_OWNER_KEY_SHA256: sha256(keys.publicKey.export({ type: 'spki', format: 'der' })),
      FC05_AUTOMATIC_EPOCH_FILE: paths.epoch, FC05_AUTOMATIC_GRANT_FILE: paths.grant,
      RELEASE_COMMIT_SHA: releaseSha, RELEASE_IMAGE_DIGEST: releaseDigest };
    const cfg = { get: (key: string) => config[key] } as ConfigService;
    const authority = new AutomaticNoticeAuthority(cfg);
    const selection = { revision: 1, accountHash, groupHash };
    const facts: NoticeFacts = { sourceHash: sha256('source'), accountHash, accountVersion: 1,
      destination: group ? { kind: 'GROUP', selection } : { kind: 'CUSTOMER', customerId: 'customer-test', identityId: 'identity-test',
        identityHash: sha256('identity'), consentVersion: 1, consentEvidence: sha256('consent') } };
    const event = group ? 'CASH_CLOSED' : 'DELIVERY_KITCHEN_EXIT';
    const key = 'fc05:' + event + ':test-source', attemptId = 'attempt-test';
    const target = group ? { kind: 'GROUP' as const, selection } : { kind: 'CUSTOMER' as const, phone: '573000000001' };
    const body = group ? 'Cierre de caja' : 'Tu pedido va en camino';
    const bytes = Buffer.from('%PDF-1.7 test only');
    const document = group ? { bytes, sha256: sha256(bytes), fileName: 'cierre.pdf' } : null;
    const factsHash = deterministicNotificationHash(facts), policyHash = deterministicNotificationHash(policy);
    const payloadHash = deterministicNotificationHash({ contract: NOTICE_CONTRACT, key, factsHash, policyHash,
      authorizationId: grant.authorizationId, bodyHash: sha256(body), documentHash: document?.sha256 ?? null });
    const expiresAt = new Date(Date.now() + 30_000);
    const row = { key, event, sourceId: 'test-source', sourceVersion: 1, actorId: 'test-actor', occurredAt: new Date(),
      status: 'IN_FLIGHT', attemptId, authorizationId: grant.authorizationId, payloadHash, documentHash: document?.sha256 ?? null,
      leaseUntil: expiresAt, expiresAt, facts, factsHash, policyHash } as unknown as WhatsappAutomaticNotice;
    const input = { grant, key, attemptId, payloadHash, accountHash, accountVersion: 1, target, body, document, expiresAt,
      dailyLimit: 5, perDestinationDailyLimit: 2 } satisfies Parameters<AutomaticNoticeTransport['dispatch']>[0];
    const tx = { whatsappAutomaticNotice: { findUnique: jest.fn().mockResolvedValue(row) },
      whatsappProviderAccount: { findUnique: jest.fn().mockResolvedValue(account) },
      $queryRaw: jest.fn(async (parts: TemplateStringsArray) => parts.join('').includes('whatsapp_automatic_notices')
        ? [{ key }] : [{ key: 'whatsapp.channel.v1' }, { key: 'whatsapp.automatic-notices.v1' }]) };
    const source = { read: jest.fn().mockResolvedValue({ facts, target, body, render: group ? async () => document : null }) };
    const notices = { policy: jest.fn().mockResolvedValue(policy), channelEnabled: jest.fn().mockResolvedValue(true) };
    const groups = { assertSelectionForTransport: jest.fn().mockResolvedValue({ groupJid, groupHash }) };
    const modules = { get: jest.fn(({ name }) => ({ AutomaticNoticeAuthority: authority,
      AutomaticNoticeSourceService: source, AutomaticNoticeService: notices, WhatsappClosingGroupService: groups } as Record<string, unknown>)[name]) };
    const inbound = { processInboundWebhook: jest.fn().mockResolvedValue(undefined) };
    const gateway = new SofiaWhatsappQrGatewayService(tx as unknown as PrismaService, {} as AuditService, cfg,
      inbound as unknown as WhatsappInboundConsumer, {} as SofiaWhatsappQrGatewayProvider, modules as unknown as ModuleRef);
    const socket = { sendMessage: jest.fn(async (jid: string, _content: unknown, options: { messageId: string }) => ({
      key: { id: options.messageId, remoteJid: jid, fromMe: true } })) };
    const lease = { sessionName: 'test-session', ownerHash: 'test-owner', fencingToken: 1, leaseExpiresAt: expiresAt.toISOString() };
    const internals = gateway as unknown as { activeLease: typeof lease; intentionalShutdown: boolean;
      real: { socket: typeof socket | null; verifiedBinding: typeof binding; connectionStatus: string };
      ownership: { runFenced: jest.Mock; assertCurrent: jest.Mock };
      getQrRuntimeGate(): Promise<{ allowed: boolean }>;
      connectedAccountBinding(): { ok: true; value: typeof binding };
      onRealMessageUpdates(updates: unknown[], socket: unknown, token: number): Promise<void>;
      onAutomaticGroupReceipts(updates: unknown[], socket: unknown, token: number): Promise<void> };
    internals.activeLease = lease;
    Object.assign(internals.real, { socket, verifiedBinding: binding, connectionStatus: 'CONNECTED' });
    internals.ownership.runFenced = jest.fn(async (_lease, fn) => ({ lease, result: await fn() }));
    internals.ownership.assertCurrent = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(internals, 'getQrRuntimeGate').mockResolvedValue({ allowed: true });
    jest.spyOn(internals, 'connectedAccountBinding').mockReturnValue({ ok: true, value: binding });
    jest.spyOn(gateway, 'getVerifiedTransactionalAccountId').mockResolvedValue(account.id);
    const transport = new AutomaticNoticeQrTransport(authority, gateway);
    const dispatch = () => transport.dispatch(input, tx as unknown as Prisma.TransactionClient);
    return { authority, transport, dispatch, input, config, grant, writeGrant, writeEpoch, paths, journal, socket, internals, row,
      account, accountHash, policy, facts, source, notices, tx, groups, groupJid, groupHash, inbound };
  }

  it.each([false, true])('dispatches through the real adapter for group=%s, records acceptance and rejects duplicate reservation', async group => {
    const h = harness(group);
    expect((await h.transport.deployment())?.ready).toBe(true);
    const result = await h.dispatch();
    expect(result.status).toBe('ACCEPTED');
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
    const [jid, content, options] = h.socket.sendMessage.mock.calls[0]!;
    expect(jid).toBe(group ? h.groupJid : '573000000001@s.whatsapp.net');
    expect(content).toMatchObject(group ? { mimetype: 'application/pdf' } : { text: 'Tu pedido va en camino' });
    expect(options.messageId).toMatch(/^[A-F0-9]{32}$/);
    expect(h.internals.ownership.runFenced).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(h.journal).filter(n => n.startsWith('k-'))).toHaveLength(1);
    expect(fs.readdirSync(h.journal).filter(n => n.startsWith('a-'))).toHaveLength(1);
    expect((await h.dispatch()).status).toBe('REJECTED_BEFORE_IO');
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
    if (result.status !== 'ACCEPTED') throw Error('Expected provider acceptance');
    const receiptInput = { accountHash: h.accountHash, payloadHash: h.input.payloadHash, providerMessageHash: result.providerMessageHash };
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
    await h.internals.onRealMessageUpdates([{ key: { id: options.messageId, remoteJid: jid, fromMe: false }, update: { status: 3 } }], h.socket, 1);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
    if (group) {
      await h.internals.onAutomaticGroupReceipts([{ key: { id: options.messageId, remoteJid: jid, fromMe: true },
        receipt: { userJid: '573000000001@s.whatsapp.net', receiptTimestamp: Math.floor(Date.now()/1000) } }], h.socket, 1);
      expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
      await h.internals.onAutomaticGroupReceipts([{ key: { id: options.messageId, remoteJid: jid, fromMe: true },
        receipt: { userJid: '573000000008@s.whatsapp.net', receiptTimestamp: Math.floor(Date.now()/1000) } }], h.socket, 1);
    } else await h.internals.onRealMessageUpdates([{ key: { id: options.messageId, remoteJid: jid, fromMe: true }, update: { status: 3 } }], h.socket, 1);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toMatchObject({ hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await h.transport.readDeliveryReceipt({ ...receiptInput, payloadHash: sha256('other') })).toBeNull();
  });

  it('routes only exact automatic reservations away from the legacy status consumer', async () => {
    const h = harness();
    const result = await h.dispatch();
    if (result.status !== 'ACCEPTED') throw Error('Expected acceptance');
    const [jid,,options] = h.socket.sendMessage.mock.calls[0]!;
    const update = (id:string, remoteJid:string, status:number) => [{key:{id,remoteJid,fromMe:true},update:{status}}];
    await h.internals.onRealMessageUpdates(update(options.messageId,jid,2),h.socket,1);
    expect(h.inbound.processInboundWebhook).not.toHaveBeenCalled();
    expect(await h.transport.readDeliveryReceipt({accountHash:h.accountHash,payloadHash:h.input.payloadHash,providerMessageHash:result.providerMessageHash})).toBeNull();
    for (const status of [3,4,3]) await h.internals.onRealMessageUpdates(update(options.messageId,jid,status),h.socket,1);
    expect(h.inbound.processInboundWebhook).not.toHaveBeenCalled();
    expect(fs.readdirSync(h.journal).filter(n=>n.startsWith('d-'))).toHaveLength(1);
    await h.internals.onRealMessageUpdates(update('different-message',jid,3),h.socket,1);
    await h.internals.onRealMessageUpdates(update(options.messageId,'573000000002@s.whatsapp.net',3),h.socket,1);
    expect(h.inbound.processInboundWebhook).toHaveBeenCalledTimes(2);
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('reconciles individual receipts carrying only a verified provider LID mapping', async () => {
    const h=harness();
    const result=await h.dispatch();
    if(result.status!=='ACCEPTED') throw Error('Expected acceptance');
    const id=h.socket.sendMessage.mock.calls[0]![2].messageId;
    const receiptInput={accountHash:h.accountHash,payloadHash:h.input.payloadHash,providerMessageHash:result.providerMessageHash};
    const getPNForLID=jest.fn().mockResolvedValue(null);
    Object.assign(h.socket,{signalRepository:{lidMapping:{getPNForLID}}});
    const lid='123456789012345@lid';
    const update=(fromMe:boolean,status=3)=>[{key:{id,remoteJid:lid,fromMe},update:{status}}];
    await h.internals.onRealMessageUpdates(update(true),h.socket,1);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
    getPNForLID.mockResolvedValue('573000000002@s.whatsapp.net');
    await h.internals.onRealMessageUpdates(update(true),h.socket,1);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
    getPNForLID.mockResolvedValue('573000000001@s.whatsapp.net');
    await h.internals.onRealMessageUpdates(update(false),h.socket,1);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
    await h.internals.onRealMessageUpdates(update(true,2),h.socket,1);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toBeNull();
    await h.internals.onRealMessageUpdates(update(true),h.socket,1);
    expect(getPNForLID).toHaveBeenCalledWith(lid);
    expect(await h.transport.readDeliveryReceipt(receiptInput)).toMatchObject({hash:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each(['disabled', 'epoch', 'wrong-account', 'wrong-target', 'channel-paused', 'source-changed', 'release-change', 'journal-change', 'expired', 'allowlist-broadened', 'recipient-not-signed'])(
    'blocks %s before provider I/O', async scenario => {
      const h = harness();
      if (scenario === 'disabled') h.config.FC05_AUTOMATIC_TRANSPORT_ENABLED = false;
      if (scenario === 'epoch') h.writeEpoch(2);
      if (scenario === 'wrong-account') h.account.configurationVersion++;
      if (scenario === 'wrong-target') h.source.read.mockResolvedValue({ facts: h.facts, target: { kind: 'CUSTOMER', phone: '573000000002' }, body: h.input.body, render: null });
      if (scenario === 'channel-paused') h.notices.channelEnabled.mockResolvedValue(false);
      if (scenario === 'source-changed') h.source.read.mockRejectedValue(new Error('source changed'));
      if (scenario === 'release-change') h.config.RELEASE_COMMIT_SHA = 'c'.repeat(40);
      if (scenario === 'journal-change') h.config.FC05_AUTOMATIC_JOURNAL_IDENTITY_SHA256 = sha256('different inode');
      if (scenario === 'expired') h.row.leaseUntil = new Date(0);
      if (scenario === 'recipient-not-signed') { h.grant.allowedRecipientHashes = [sha256('573000000002')]; h.writeGrant(); }
      if (scenario === 'allowlist-broadened') { h.policy.allowedCustomerIds.push('foreign-customer'); h.row.policyHash = deterministicNotificationHash(h.policy); }
      expect(await h.dispatch()).toEqual({ status: 'REJECTED_BEFORE_IO' });
      expect(h.socket.sendMessage).not.toHaveBeenCalled();
    },
  );

  it.each([false,true])('normal operation needs no signing files and still requires verified source/group=%s', async group => {
    const h=harness(group);
    h.config.FC05_AUTOMATIC_OPERATIONAL_ENABLED=true;
    for (const path of Object.values(h.paths)) fs.unlinkSync(path);
    const deployment=await h.transport.deployment();
    expect(deployment).toMatchObject({mode:'operational',ready:true});
    const grant=resolveAutomaticAuthorization(deployment!,{policy:h.policy,accountHash:h.accountHash,
      occurredAt:h.row.occurredAt,groupHash:group?h.groupHash:undefined})!;
    expect(grant.mode).toBe('operational');
    expect(grant.validFrom).toBeUndefined();
    expect(grant.expiresAt).toBeUndefined();
    h.input.grant=grant as AutomaticGrant;
    h.row.authorizationId=grant.authorizationId;
    h.input.payloadHash=h.row.payloadHash=deterministicNotificationHash({contract:NOTICE_CONTRACT,key:h.row.key,
      factsHash:h.row.factsHash,policyHash:h.row.policyHash,authorizationId:grant.authorizationId,
      bodyHash:sha256(h.input.body),documentHash:h.row.documentHash});
    expect((await h.dispatch()).status).toBe('ACCEPTED');
    expect((await h.dispatch()).status).toBe('REJECTED_BEFORE_IO');
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('normal mode cannot claim a different QR account or send while paused', async () => {
    const h=harness();h.config.FC05_AUTOMATIC_OPERATIONAL_ENABLED=true;
    const deployment=await h.transport.deployment();
    expect(resolveAutomaticAuthorization(deployment!,{policy:{...h.policy,accountId:'different'},accountHash:h.accountHash,
      occurredAt:h.row.occurredAt})).toBeNull();
    expect(resolveAutomaticAuthorization(deployment!,{policy:{...h.policy,paused:true},accountHash:h.accountHash,
      occurredAt:h.row.occurredAt})).toBeNull();
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });

  it('burns the durable key on unknown outcome and will never blindly retry', async () => {
    const h = harness(); h.socket.sendMessage.mockRejectedValue(new Error('socket uncertain'));
    expect(await h.dispatch()).toEqual({ status: 'UNKNOWN' });
    expect(await h.dispatch()).toEqual({ status: 'REJECTED_BEFORE_IO' });
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('checks revocation again after reservation and never invokes a revoked deployment', async () => {
    const h = harness(), reserve = h.authority.reserve.bind(h.authority);
    jest.spyOn(h.authority, 'reserve').mockImplementation(input => { const r = reserve(input); h.writeEpoch(2); return r; });
    expect(await h.dispatch()).toEqual({ status: 'REJECTED_BEFORE_IO' });
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
    expect(fs.readdirSync(h.journal).filter(n => n.startsWith('k-'))).toHaveLength(1);
  });

  it('does not steal an uncertain reservation lock or accept unsafe files', async () => {
    const h = harness();
    fs.mkdirSync(join(h.journal, '.reservation-lock'), { mode: 0o700 });
    expect(await h.transport.deployment()).toBeNull();
    expect(await h.dispatch()).toEqual({ status: 'REJECTED_BEFORE_IO' });
    expect(fs.existsSync(join(h.journal, '.reservation-lock'))).toBe(true);
    fs.rmdirSync(join(h.journal, '.reservation-lock'));
    fs.chmodSync(h.paths.grant, 0o644);
    expect(await h.transport.deployment()).toBeNull();
  });
});
